#!/usr/bin/env bun
/**
 * tools/gen-schema.ts — Zero-dependency TypeScript (`model.d.ts`) to JSON Schema (2020-12)
 * generator and CI drift gate for all 15 SHC2 codecs.
 *
 * - Generates `codecs/<name>/model.schema.json` directly from `codecs/<name>/model.d.ts`
 *   for all 14 non-`cycle-log` codecs.
 * - Verifies `codecs/cycle-log/model.schema.json` freshness via `codecs/cycle-log/make-schema.ts`
 *   without overwriting it (`cycle-log/make-schema.ts` remains its sole owner).
 *
 * Usage:
 *   bun tools/gen-schema.ts --write   generate/update the 14 schemas and verify cycle-log
 *   bun tools/gen-schema.ts --check   verify all 15/15 schemas match disk byte-for-byte (default)
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

export const REPO_ROOT = join(import.meta.dir, "..");
const SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";
const SCHEMA_BASE = "https://lab.smarthealth.cards/codecs";

/* ------------------------------------------------------------------ */
/* JSDoc / TSDoc parser                                                */
/* ------------------------------------------------------------------ */

export interface ParsedDoc {
  text: string;
  tags: [string, string][];
}

const KNOWN_TAGS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "format",
  "example",
  "code",
  "integer",
  "deprecated",
  "profile-fixed",
  "wire-only",
  "derived-only",
  "fhir-required",
]);

export function parseDoc(raw: string): ParsedDoc {
  const lines = raw
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, ""));

  const proseLines: string[] = [];
  const tags: [string, string][] = [];
  let currentTag: { name: string; lines: string[] } | null = null;
  let inFence = false;

  const flushTag = () => {
    if (!currentTag) return;
    const val = currentTag.lines.join("\n").trim();
    tags.push([currentTag.name, val]);
    currentTag = null;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      if (currentTag) currentTag.lines.push(line);
      else proseLines.push(line);
      continue;
    }

    if (!inFence) {
      // Tag at start of line: @tagName [value]
      const lineTag = /^@([a-zA-Z][a-zA-Z0-9_-]*)(?:\s+(.*))?$/.exec(trimmed);
      if (lineTag && KNOWN_TAGS.has(lineTag[1]!)) {
        flushTag();
        currentTag = { name: lineTag[1]!, lines: [lineTag[2] ?? ""] };
        continue;
      }

      // Inline tag in single-line doc comment (e.g., `Male. @code http://...`)
      if (!currentTag) {
        const inlineRe = /(?:^|\s)@([a-zA-Z][a-zA-Z0-9_-]*)(?:\s+(.*))?$/;
        const m = inlineRe.exec(line);
        if (m && KNOWN_TAGS.has(m[1]!)) {
          const before = line.slice(0, m.index).trim();
          if (before) proseLines.push(before);
          tags.push([m[1]!, (m[2] ?? "").trim()]);
          continue;
        }
      }
    }

    if (currentTag) {
      currentTag.lines.push(line);
    } else {
      proseLines.push(line);
    }
  }
  flushTag();

  // Collapse prose whitespace cleanly (preserving paragraph breaks)
  const text = proseLines
    .join("\n")
    .trim()
    .replace(/\n{3,}/g, "\n\n")
    .split("\n\n")
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");

  return { text, tags };
}

function getTags(doc: ParsedDoc | undefined, name: string): string[] {
  if (!doc) return [];
  return doc.tags.filter(([k]) => k === name).map(([, v]) => v);
}

/** Extracts the first sentence of prose for JSON Schema `title`, avoiding splits inside e.g. / decimals / ranges. */
function firstSentence(text: string): string {
  const firstPara = text.split("\n\n")[0] ?? text;
  const flat = firstPara.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  // Walk to find first sentence-ending `.` followed by space/EOL that is not inside backticks, ranges (`..`), or abbreviations
  let inCode = false;
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i]!;
    if (ch === "`") {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (ch === "." && (i === flat.length - 1 || flat[i + 1] === " ")) {
      if (flat[i - 1] === "." || flat[i + 1] === ".") continue;
      const prefix = flat.slice(0, i + 1);
      if (/(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|St|Jr|Sr)\.$/.test(prefix)) continue;
      if (i > 0 && /\d/.test(flat[i - 1]!) && i + 1 < flat.length && /\d/.test(flat[i + 1]!)) continue;
      return prefix.slice(0, -1).trim();
    }
  }
  return flat.replace(/\.$/, "").trim();
}

/* ------------------------------------------------------------------ */
/* Lexer for TypeScript .d.ts files                                    */
/* ------------------------------------------------------------------ */

type TokKind = "jsdoc" | "ident" | "string" | "number" | "punct" | "eof";
interface Tok {
  kind: TokKind;
  value: string;
  pos: number;
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i]!;

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }

    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }

    // Block comment or JSDoc
    if (ch === "/" && src[i + 1] === "*") {
      const start = i;
      const isJsDoc = src[i + 2] === "*" && src[i + 3] !== "/";
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      const body = src.slice(isJsDoc ? start + 3 : start + 2, i);
      i += 2;
      if (isJsDoc) {
        toks.push({ kind: "jsdoc", value: body, pos: start });
      }
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let val = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const esc = src[i + 1]!;
          i += 2;
          if (esc === "n") val += "\n";
          else if (esc === "r") val += "\r";
          else if (esc === "t") val += "\t";
          else if (esc === "\\") val += "\\";
          else if (esc === quote) val += quote;
          else val += esc;
        } else {
          val += src[i]!;
          i++;
        }
      }
      if (i >= n) throw new Error(`Unterminated string literal at offset ${start}`);
      i++; // closing quote
      toks.push({ kind: "string", value: val, pos: start });
      continue;
    }

    // Number literal
    if (ch >= "0" && ch <= "9") {
      const start = i;
      while (i < n && ((src[i]! >= "0" && src[i]! <= "9") || src[i] === "_")) i++;
      if (src[i] === "." && i + 1 < n && src[i + 1]! >= "0" && src[i + 1]! <= "9") {
        i++;
        while (i < n && ((src[i]! >= "0" && src[i]! <= "9") || src[i] === "_")) i++;
      }
      toks.push({ kind: "number", value: src.slice(start, i).replace(/_/g, ""), pos: start });
      continue;
    }

    // Identifier
    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      const start = i;
      while (
        i < n &&
        ((src[i]! >= "a" && src[i]! <= "z") ||
          (src[i]! >= "A" && src[i]! <= "Z") ||
          (src[i]! >= "0" && src[i]! <= "9") ||
          src[i] === "_" ||
          src[i] === "$")
      ) {
        i++;
      }
      toks.push({ kind: "ident", value: src.slice(start, i), pos: start });
      continue;
    }

    // Two-character arrow `=>`
    if (ch === "=" && src[i + 1] === ">") {
      toks.push({ kind: "punct", value: "=>", pos: i });
      i += 2;
      continue;
    }

    // Single-char punctuation
    if ("{}[]()<>:;,?|&=-.".includes(ch)) {
      toks.push({ kind: "punct", value: ch, pos: i });
      i++;
      continue;
    }

    throw new Error(`Unexpected character ${JSON.stringify(ch)} at offset ${i}`);
  }

  toks.push({ kind: "eof", value: "", pos: n });
  return toks;
}

/* ------------------------------------------------------------------ */
/* TypeScript AST                                                      */
/* ------------------------------------------------------------------ */

export type TypeNode =
  | { kind: "primitive"; name: "string" | "number" | "boolean" | "null" | "unknown" | "any" | "undefined" | "never" | "void" | "object" }
  | { kind: "literal"; value: string | number | boolean | null }
  | { kind: "ref"; name: string; typeArgs?: TypeNode[] }
  | { kind: "array"; element: TypeNode }
  | { kind: "tuple"; elements: TypeNode[] }
  | { kind: "record"; key: TypeNode; value: TypeNode }
  | { kind: "object"; properties: PropMember[]; indexSignature?: IndexSig }
  | { kind: "union"; branches: UnionBranch[] }
  | { kind: "intersection"; members: TypeNode[] }
  | { kind: "function" };

export interface UnionBranch {
  doc?: ParsedDoc;
  type: TypeNode;
}

export interface PropMember {
  name: string;
  optional: boolean;
  readonly: boolean;
  type: TypeNode;
  doc?: ParsedDoc;
}

export interface IndexSig {
  keyName: string;
  keyType: TypeNode;
  valueType: TypeNode;
  doc?: ParsedDoc;
}

export interface InterfaceDecl {
  kind: "interface";
  name: string;
  typeParams: string[];
  extendsList: string[];
  properties: PropMember[];
  indexSignature?: IndexSig;
  doc?: ParsedDoc;
}

export interface TypeAliasDecl {
  kind: "type";
  name: string;
  typeParams: string[];
  type: TypeNode;
  doc?: ParsedDoc;
}

export type Decl = InterfaceDecl | TypeAliasDecl;

export interface ParsedFile {
  bannerDoc?: ParsedDoc;
  decls: Map<string, Decl>;
  order: string[];
}

/* ------------------------------------------------------------------ */
/* Recursive-descent parser                                            */
/* ------------------------------------------------------------------ */

class Parser {
  private pos = 0;
  constructor(private toks: Tok[]) {}

  private peek(offset = 0): Tok {
    return this.toks[Math.min(this.pos + offset, this.toks.length - 1)]!;
  }

  private next(): Tok {
    const t = this.peek();
    if (this.pos < this.toks.length - 1) this.pos++;
    return t;
  }

  private isPunct(p: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.kind === "punct" && t.value === p;
  }

  private isIdent(name: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t.kind === "ident" && t.value === name;
  }

  private expectPunct(p: string): void {
    const t = this.next();
    if (t.kind !== "punct" || t.value !== p) {
      throw new Error(`Expected ${JSON.stringify(p)}, got ${t.kind} ${JSON.stringify(t.value)} at offset ${t.pos}`);
    }
  }

  private expectIdent(name?: string): string {
    const t = this.next();
    if (t.kind !== "ident" || (name !== undefined && t.value !== name)) {
      throw new Error(
        `Expected identifier${name ? ` ${JSON.stringify(name)}` : ""}, got ${t.kind} ${JSON.stringify(t.value)} at offset ${t.pos}`,
      );
    }
    return t.value;
  }

  private takeJsDoc(): ParsedDoc | undefined {
    let last: ParsedDoc | undefined;
    while (this.peek().kind === "jsdoc") {
      last = parseDoc(this.next().value);
    }
    return last;
  }

  parseFile(): ParsedFile {
    const decls = new Map<string, Decl>();
    const order: string[] = [];
    let bannerDoc: ParsedDoc | undefined;

    // If the file begins with a JSDoc followed by another JSDoc (or explicitly carries
    // file-banner metadata like `Entry type:`), capture it as the file-top banner.
    if (
      this.peek().kind === "jsdoc" &&
      (this.peek(1).kind === "jsdoc" || /Entry type:\s*`\w+`|Codec metadata/i.test(this.peek().value))
    ) {
      bannerDoc = parseDoc(this.next().value);
    }

    while (this.peek().kind !== "eof") {
      const doc = this.takeJsDoc();
      if (this.peek().kind === "eof") break;

      if (this.isIdent("export")) {
        this.next();
        if (this.isIdent("declare")) this.next();
        if (this.isIdent("interface")) {
          const d = this.parseInterface(doc);
          decls.set(d.name, d);
          order.push(d.name);
        } else if (this.isIdent("type")) {
          const d = this.parseTypeAlias(doc);
          decls.set(d.name, d);
          order.push(d.name);
        } else {
          this.skipStatement();
        }
      } else if (this.isIdent("interface")) {
        const d = this.parseInterface(doc);
        decls.set(d.name, d);
        order.push(d.name);
      } else if (this.isIdent("type")) {
        const d = this.parseTypeAlias(doc);
        decls.set(d.name, d);
        order.push(d.name);
      } else {
        this.skipStatement();
      }
    }

    return { bannerDoc, decls, order };
  }

  private skipStatement(): void {
    let depth = 0;
    while (this.peek().kind !== "eof") {
      const t = this.next();
      if (t.kind === "punct") {
        if (t.value === "{" || t.value === "(" || t.value === "[") depth++;
        else if (t.value === "}" || t.value === ")" || t.value === "]") {
          depth = Math.max(0, depth - 1);
          if (depth === 0 && t.value === "}") return;
        } else if (t.value === ";" && depth === 0) {
          return;
        }
      }
    }
  }

  private parseTypeParams(): string[] {
    const params: string[] = [];
    if (!this.isPunct("<")) return params;
    this.next(); // <
    while (!this.isPunct(">") && this.peek().kind !== "eof") {
      params.push(this.expectIdent());
      // Skip optional `extends ...` or `= ...`
      let angleDepth = 0;
      while (this.peek().kind !== "eof") {
        if (this.isPunct("<")) angleDepth++;
        else if (this.isPunct(">")) {
          if (angleDepth === 0) break;
          angleDepth--;
        } else if (this.isPunct(",") && angleDepth === 0) {
          this.next();
          break;
        }
        this.next();
      }
    }
    this.expectPunct(">");
    return params;
  }

  private parseInterface(doc?: ParsedDoc): InterfaceDecl {
    this.expectIdent("interface");
    const name = this.expectIdent();
    const typeParams = this.parseTypeParams();
    const extendsList: string[] = [];
    if (this.isIdent("extends")) {
      this.next();
      do {
        const base = this.expectIdent();
        if (this.isPunct("<")) this.skipAngleBalanced();
        extendsList.push(base);
      } while (this.isPunct(",") && (this.next(), true));
    }
    const { properties, indexSignature } = this.parseObjectBody();
    return { kind: "interface", name, typeParams, extendsList, properties, indexSignature, doc };
  }

  private parseTypeAlias(doc?: ParsedDoc): TypeAliasDecl {
    this.expectIdent("type");
    const name = this.expectIdent();
    const typeParams = this.parseTypeParams();
    this.expectPunct("=");
    const type = this.parseType();
    if (this.isPunct(";")) this.next();
    return { kind: "type", name, typeParams, type, doc };
  }

  private skipAngleBalanced(): void {
    this.expectPunct("<");
    let depth = 1;
    while (depth > 0 && this.peek().kind !== "eof") {
      const t = this.next();
      if (t.kind === "punct" && t.value === "<") depth++;
      else if (t.kind === "punct" && t.value === ">") depth--;
    }
  }

  private parseObjectBody(): { properties: PropMember[]; indexSignature?: IndexSig } {
    this.expectPunct("{");
    const properties: PropMember[] = [];
    let indexSignature: IndexSig | undefined;

    while (!this.isPunct("}") && this.peek().kind !== "eof") {
      const memberDoc = this.takeJsDoc();
      if (this.isPunct("}")) break;

      let isReadonly = false;
      if (this.isIdent("readonly") && !this.isPunct(":", 1) && !this.isPunct("?", 1)) {
        isReadonly = true;
        this.next();
      }

      // Index signature: [key: string]: Type
      if (this.isPunct("[")) {
        this.next();
        const keyName = this.expectIdent();
        this.expectPunct(":");
        const keyType = this.parseType();
        this.expectPunct("]");
        this.expectPunct(":");
        const valueType = this.parseType();
        if (this.isPunct(";") || this.isPunct(",")) this.next();
        indexSignature = { keyName, keyType, valueType, doc: memberDoc };
        continue;
      }

      // Property name (ident or string literal)
      const nameTok = this.next();
      if (nameTok.kind !== "ident" && nameTok.kind !== "string") {
        throw new Error(`Expected property name, got ${nameTok.kind} ${JSON.stringify(nameTok.value)} at offset ${nameTok.pos}`);
      }
      let optional = false;
      if (this.isPunct("?")) {
        optional = true;
        this.next();
      }
      this.expectPunct(":");
      const propType = this.parseType();
      if (this.isPunct(";") || this.isPunct(",")) this.next();
      properties.push({
        name: nameTok.value,
        optional,
        readonly: isReadonly,
        type: propType,
        doc: memberDoc,
      });
    }

    this.expectPunct("}");
    return { properties, indexSignature };
  }

  private parseType(): TypeNode {
    return this.parseUnion();
  }

  private parseUnion(): TypeNode {
    const branches: UnionBranch[] = [];

    // Handle leading JSDoc and optional leading `|`
    let firstDoc = this.takeJsDoc();
    if (this.isPunct("|")) {
      this.next();
      const afterPipeDoc = this.takeJsDoc();
      if (afterPipeDoc) firstDoc = afterPipeDoc;
    }

    const firstType = this.parseIntersection();
    branches.push({ doc: firstDoc, type: firstType });

    while (true) {
      // Save position in case a JSDoc belongs to a following member rather than another union branch
      const save = this.pos;
      let branchDoc = this.takeJsDoc();
      if (!this.isPunct("|")) {
        this.pos = save;
        break;
      }
      this.next(); // consume `|`
      const afterPipeDoc = this.takeJsDoc();
      if (afterPipeDoc) branchDoc = afterPipeDoc;
      const t = this.parseIntersection();
      branches.push({ doc: branchDoc, type: t });
    }

    if (branches.length === 1 && !branches[0]!.doc) {
      return branches[0]!.type;
    }
    return { kind: "union", branches };
  }

  private parseIntersection(): TypeNode {
    const members: TypeNode[] = [this.parsePostfix()];
    while (this.isPunct("&")) {
      this.next();
      members.push(this.parsePostfix());
    }
    return members.length === 1 ? members[0]! : { kind: "intersection", members };
  }

  private parsePostfix(): TypeNode {
    // Handle `readonly T[]` or `readonly [A, B]`
    if (this.isIdent("readonly")) {
      this.next();
    }
    let node = this.parsePrimary();
    while (this.isPunct("[") && this.isPunct("]", 1)) {
      this.next();
      this.next();
      node = { kind: "array", element: node };
    }
    return node;
  }

  private parsePrimary(): TypeNode {
    const t = this.peek();

    // Parenthesized type or function type: `(T)` vs `(a: A) => R`
    if (this.isPunct("(")) {
      if (this.looksLikeFunctionType()) {
        this.skipFunctionType();
        return { kind: "function" };
      }
      this.next(); // (
      const inner = this.parseType();
      this.expectPunct(")");
      return inner;
    }

    // Inline object type: `{ ... }`
    if (this.isPunct("{")) {
      const { properties, indexSignature } = this.parseObjectBody();
      return { kind: "object", properties, indexSignature };
    }

    // Tuple type: `[A, B, ...]`
    if (this.isPunct("[")) {
      this.next();
      const elements: TypeNode[] = [];
      while (!this.isPunct("]") && this.peek().kind !== "eof") {
        // Skip optional tuple element label `foo: T`
        if (this.peek().kind === "ident" && this.isPunct(":", 1)) {
          this.next();
          this.next();
        }
        elements.push(this.parseType());
        if (this.isPunct(",")) this.next();
      }
      this.expectPunct("]");
      return { kind: "tuple", elements };
    }

    // String literal
    if (t.kind === "string") {
      this.next();
      return { kind: "literal", value: t.value };
    }

    // Negative number literal
    if (this.isPunct("-") && this.peek(1).kind === "number") {
      this.next();
      const num = this.next();
      return { kind: "literal", value: -Number(num.value) };
    }

    // Positive number literal
    if (t.kind === "number") {
      this.next();
      return { kind: "literal", value: Number(t.value) };
    }

    // Identifiers: literals, primitives, built-in generics, or user type refs
    if (t.kind === "ident") {
      this.next();
      if (t.value === "true") return { kind: "literal", value: true };
      if (t.value === "false") return { kind: "literal", value: false };
      if (t.value === "null") return { kind: "primitive", name: "null" };
      if (
        t.value === "string" ||
        t.value === "number" ||
        t.value === "boolean" ||
        t.value === "unknown" ||
        t.value === "any" ||
        t.value === "undefined" ||
        t.value === "never" ||
        t.value === "void" ||
        t.value === "object"
      ) {
        return { kind: "primitive", name: t.value };
      }

      // Generic type arguments
      let typeArgs: TypeNode[] | undefined;
      if (this.isPunct("<")) {
        this.next();
        typeArgs = [];
        while (!this.isPunct(">") && this.peek().kind !== "eof") {
          typeArgs.push(this.parseType());
          if (this.isPunct(",")) this.next();
        }
        this.expectPunct(">");
      }

      if ((t.value === "Array" || t.value === "ReadonlyArray") && typeArgs?.length === 1) {
        return { kind: "array", element: typeArgs[0]! };
      }
      if (t.value === "Record" && typeArgs?.length === 2) {
        return { kind: "record", key: typeArgs[0]!, value: typeArgs[1]! };
      }
      if (t.value === "Readonly" && typeArgs?.length === 1) {
        return typeArgs[0]!;
      }

      return { kind: "ref", name: t.value, typeArgs };
    }

    throw new Error(`Unexpected token in type expression: ${t.kind} ${JSON.stringify(t.value)} at offset ${t.pos}`);
  }

  private looksLikeFunctionType(): boolean {
    let depth = 0;
    let i = 0;
    while (this.peek(i).kind !== "eof") {
      const tok = this.peek(i);
      if (tok.kind === "punct" && tok.value === "(") depth++;
      else if (tok.kind === "punct" && tok.value === ")") {
        depth--;
        if (depth === 0) {
          return this.isPunct("=>", i + 1);
        }
      }
      i++;
    }
    return false;
  }

  private skipFunctionType(): void {
    this.expectPunct("(");
    let depth = 1;
    while (depth > 0 && this.peek().kind !== "eof") {
      const tok = this.next();
      if (tok.kind === "punct" && tok.value === "(") depth++;
      else if (tok.kind === "punct" && tok.value === ")") depth--;
    }
    this.expectPunct("=>");
    this.parseType();
  }
}

export function parseDts(src: string): ParsedFile {
  const toks = tokenize(src);
  return new Parser(toks).parseFile();
}

/* ------------------------------------------------------------------ */
/* JSON Schema 2020-12 compiler                                        */
/* ------------------------------------------------------------------ */

type JsonSchema = Record<string, any>;

type SemanticKind = "string" | "number" | "boolean" | "null" | "array" | "tuple" | "object" | "mixed" | "any";

function semanticKindOf(node: TypeNode, decls: Map<string, Decl>, seen = new Set<string>()): SemanticKind {
  switch (node.kind) {
    case "primitive":
      if (node.name === "string" || node.name === "number" || node.name === "boolean" || node.name === "null" || node.name === "object") {
        return node.name;
      }
      return "any";
    case "literal":
      if (typeof node.value === "string") return "string";
      if (typeof node.value === "number") return "number";
      if (typeof node.value === "boolean") return "boolean";
      return "null";
    case "array":
      return "array";
    case "tuple":
      return "tuple";
    case "record":
    case "object":
      return "object";
    case "ref": {
      if (seen.has(node.name)) return "mixed";
      const d = decls.get(node.name);
      if (!d) return "any";
      if (d.kind === "interface") return "object";
      const next = new Set(seen);
      next.add(node.name);
      return semanticKindOf(d.type, decls, next);
    }
    case "intersection": {
      const nonEmpty = node.members.filter((m) => !isEmptyObjectNode(m));
      if (nonEmpty.length === 1) return semanticKindOf(nonEmpty[0]!, decls, seen);
      const kinds = new Set(nonEmpty.map((m) => semanticKindOf(m, decls, seen)));
      return kinds.size === 1 ? [...kinds][0]! : "mixed";
    }
    case "union": {
      const kinds = new Set(node.branches.map((b) => semanticKindOf(b.type, decls, seen)));
      return kinds.size === 1 ? [...kinds][0]! : "mixed";
    }
    case "function":
      return "any";
  }
}

function isEmptyObjectNode(node: TypeNode): boolean {
  return node.kind === "object" && node.properties.length === 0 && !node.indexSignature;
}

function isAnyOrUnknown(node: TypeNode): boolean {
  return node.kind === "primitive" && (node.name === "unknown" || node.name === "any");
}

function parseNumberTag(doc: ParsedDoc | undefined, tagName: string): number | undefined {
  const vals = getTags(doc, tagName);
  if (vals.length === 0) return undefined;
  const raw = vals[0]!.split(/\s+/)[0]!;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function parseIntTag(doc: ParsedDoc | undefined, tagName: string): number | undefined {
  const num = parseNumberTag(doc, tagName);
  return num !== undefined && Number.isInteger(num) && num >= 0 ? num : undefined;
}

function parseExamples(doc: ParsedDoc | undefined): unknown[] {
  const out: unknown[] = [];
  for (const raw of getTags(doc, "example")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Ignore fenced code blocks (typically file-level multi-line banner examples) unless they parse as JSON directly
    let candidate = trimmed;
    const fence = /^```(?:json)?\s*([\s\S]*?)```$/.exec(trimmed);
    if (fence) candidate = fence[1]!.trim();
    try {
      const parsed = JSON.parse(candidate);
      out.push(parsed);
    } catch {
      // Ignore non-JSON @example gracefully
    }
  }
  return out;
}

function docAnnotations(doc: ParsedDoc | undefined, includeTitle = true): JsonSchema {
  if (!doc) return {};
  const out: JsonSchema = {};
  if (doc.text) {
    if (includeTitle) {
      const title = firstSentence(doc.text);
      if (title) out.title = title;
    }
    out.description = doc.text;
  }
  const codes = getTags(doc, "code");
  if (codes.length > 0) {
    out.$comment = `concept ${codes[0]}`;
  }
  const examples = parseExamples(doc);
  if (examples.length > 0) {
    out.examples = examples;
  }
  return out;
}

function extractNumericConstraints(doc: ParsedDoc | undefined): JsonSchema {
  const out: JsonSchema = {};
  const min = parseNumberTag(doc, "minimum");
  const max = parseNumberTag(doc, "maximum");
  const exMin = parseNumberTag(doc, "exclusiveMinimum");
  const exMax = parseNumberTag(doc, "exclusiveMaximum");
  if (min !== undefined) out.minimum = min;
  if (max !== undefined) out.maximum = max;
  if (exMin !== undefined) out.exclusiveMinimum = exMin;
  if (exMax !== undefined) out.exclusiveMaximum = exMax;
  return out;
}

function extractStringConstraints(doc: ParsedDoc | undefined): JsonSchema {
  const out: JsonSchema = {};
  const minLen = parseIntTag(doc, "minLength");
  const maxLen = parseIntTag(doc, "maxLength");
  const patterns = getTags(doc, "pattern");
  const formats = getTags(doc, "format");
  if (minLen !== undefined) out.minLength = minLen;
  if (maxLen !== undefined) out.maxLength = maxLen;
  if (patterns.length > 0 && patterns[0]) {
    // Verify valid ECMA-262 regex before attaching
    try {
      new RegExp(patterns[0], "u");
      out.pattern = patterns[0];
    } catch {
      // Ignore invalid regex patterns gracefully
    }
  }
  if (formats.length > 0 && formats[0]) {
    out.format = formats[0].split(/\s+/)[0]!;
  }
  return out;
}

function extractArrayConstraints(doc: ParsedDoc | undefined): JsonSchema {
  const out: JsonSchema = {};
  const minItems = parseIntTag(doc, "minItems");
  const maxItems = parseIntTag(doc, "maxItems");
  if (minItems !== undefined) out.minItems = minItems;
  if (maxItems !== undefined) out.maxItems = maxItems;
  return out;
}

/** Collects all declaration names reachable from `rootName`. */
function collectReachable(rootName: string, decls: Map<string, Decl>): Set<string> {
  const visited = new Set<string>();

  const walkType = (node: TypeNode) => {
    switch (node.kind) {
      case "ref":
        walkDecl(node.name);
        if (node.typeArgs) node.typeArgs.forEach(walkType);
        break;
      case "array":
        walkType(node.element);
        break;
      case "tuple":
        node.elements.forEach(walkType);
        break;
      case "record":
        walkType(node.key);
        walkType(node.value);
        break;
      case "object":
        for (const p of node.properties) walkType(p.type);
        if (node.indexSignature) walkType(node.indexSignature.valueType);
        break;
      case "union":
        for (const b of node.branches) walkType(b.type);
        break;
      case "intersection":
        for (const m of node.members) walkType(m);
        break;
      default:
        break;
    }
  };

  const walkDecl = (name: string) => {
    if (visited.has(name)) return;
    const d = decls.get(name);
    if (!d) return;
    visited.add(name);
    if (d.kind === "interface") {
      for (const base of d.extendsList) walkDecl(base);
      for (const p of d.properties) walkType(p.type);
      if (d.indexSignature) walkType(d.indexSignature.valueType);
    } else {
      walkType(d.type);
    }
  };

  walkDecl(rootName);
  return visited;
}

/** Resolves an interface (including any `extends` bases) into flat properties + indexSignature. */
function resolveObjectShape(
  node: TypeNode | InterfaceDecl,
  decls: Map<string, Decl>,
  seen = new Set<string>(),
): { properties: PropMember[]; indexSignature?: IndexSig } | null {
  if ("kind" in node && node.kind === "interface") {
    const propsMap = new Map<string, PropMember>();
    let indexSig: IndexSig | undefined;
    for (const base of node.extendsList) {
      if (seen.has(base)) continue;
      const bd = decls.get(base);
      if (!bd || bd.kind !== "interface") continue;
      const nextSeen = new Set(seen);
      nextSeen.add(base);
      const baseShape = resolveObjectShape(bd, decls, nextSeen);
      if (baseShape) {
        for (const p of baseShape.properties) propsMap.set(p.name, p);
        if (baseShape.indexSignature) indexSig = baseShape.indexSignature;
      }
    }
    for (const p of node.properties) propsMap.set(p.name, p);
    if (node.indexSignature) indexSig = node.indexSignature;
    return { properties: [...propsMap.values()], indexSignature: indexSig };
  }

  if (node.kind === "object") {
    return { properties: node.properties, indexSignature: node.indexSignature };
  }

  if (node.kind === "ref") {
    if (seen.has(node.name)) return null;
    const d = decls.get(node.name);
    if (!d) return null;
    const nextSeen = new Set(seen);
    nextSeen.add(node.name);
    if (d.kind === "interface") return resolveObjectShape(d, decls, nextSeen);
    return resolveObjectShape(d.type, decls, nextSeen);
  }

  return null;
}

function compileObjectShape(
  shape: { properties: PropMember[]; indexSignature?: IndexSig },
  decls: Map<string, Decl>,
): JsonSchema {
  if (shape.properties.length === 0 && !shape.indexSignature) {
    return { type: "object" };
  }

  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  for (const p of shape.properties) {
    if (!p.optional) required.push(p.name);
    properties[p.name] = compileTypeWithDoc(p.type, p.doc, decls);
  }

  const out: JsonSchema = { type: "object", properties };
  if (required.length > 0) out.required = required;

  if (shape.indexSignature) {
    out.additionalProperties = isAnyOrUnknown(shape.indexSignature.valueType)
      ? true
      : compileType(shape.indexSignature.valueType, decls);
  } else {
    out.additionalProperties = false;
  }

  return out;
}

function compileLiteralBranches(
  branches: { value: string | number | boolean; doc?: ParsedDoc }[],
  typeName: "string" | "integer" | "number" | "boolean",
): JsonSchema {
  const hasAnnotations = branches.some(
    (b) => (b.doc && (b.doc.text || getTags(b.doc, "code").length > 0)),
  );
  if (!hasAnnotations) {
    if (branches.length === 1) return { const: branches[0]!.value };
    return { type: typeName, enum: branches.map((b) => b.value) };
  }
  return {
    type: typeName,
    oneOf: branches.map((b) => {
      const item: JsonSchema = { const: b.value };
      if (b.doc?.text) item.description = b.doc.text;
      const code = getTags(b.doc, "code")[0];
      if (code) item.$comment = `concept ${code}`;
      return item;
    }),
  };
}

function compileType(node: TypeNode, decls: Map<string, Decl>, doc?: ParsedDoc): JsonSchema {
  switch (node.kind) {
    case "primitive": {
      switch (node.name) {
        case "string":
          return { type: "string" };
        case "number":
          return { type: getTags(doc, "integer").length > 0 ? "integer" : "number" };
        case "boolean":
          return { type: "boolean" };
        case "null":
          return { type: "null" };
        case "object":
          return { type: "object" };
        case "unknown":
        case "any":
        case "undefined":
        case "void":
          return {};
        case "never":
          return { not: {} };
      }
    }
    case "literal":
      return { const: node.value };

    case "ref": {
      if (decls.has(node.name)) {
        return { $ref: `#/$defs/${node.name}` };
      }
      // Built-in host types not declared in model.d.ts (e.g. Date, Uint8Array)
      return {};
    }

    case "array": {
      const itemSchema = compileType(node.element, decls);
      const elemKind = semanticKindOf(node.element, decls);
      if (elemKind === "number" && doc) {
        Object.assign(itemSchema, extractNumericConstraints(doc));
      }
      return {
        type: "array",
        items: itemSchema,
        ...extractArrayConstraints(doc),
      };
    }

    case "tuple": {
      const numBounds = doc ? extractNumericConstraints(doc) : {};
      const hasNumBounds = Object.keys(numBounds).length > 0;
      const prefixItems = node.elements.map((el) => {
        const s = compileType(el, decls);
        if (hasNumBounds && semanticKindOf(el, decls) === "number") {
          Object.assign(s, numBounds);
        }
        return s;
      });
      return {
        type: "array",
        prefixItems,
        items: false,
        minItems: prefixItems.length,
        maxItems: prefixItems.length,
      };
    }

    case "record":
      return {
        type: "object",
        additionalProperties: isAnyOrUnknown(node.value) ? true : compileType(node.value, decls),
      };

    case "object":
      return compileObjectShape({ properties: node.properties, indexSignature: node.indexSignature }, decls);

    case "intersection": {
      // TypeScript `(string & {})` autocomplete-preserving open string idiom
      const nonEmpty = node.members.filter((m) => !isEmptyObjectNode(m));
      if (nonEmpty.length === 0) return { type: "object" };
      if (nonEmpty.length === 1) return compileType(nonEmpty[0]!, decls, doc);

      // Flatten intersections of objects/interfaces so `additionalProperties: false` works cleanly
      const shapes = nonEmpty.map((m) => resolveObjectShape(m, decls));
      if (shapes.every((s) => s !== null)) {
        const mergedProps = new Map<string, PropMember>();
        let mergedIndex: IndexSig | undefined;
        for (const s of shapes) {
          for (const p of s!.properties) mergedProps.set(p.name, p);
          if (s!.indexSignature) mergedIndex = s!.indexSignature;
        }
        return compileObjectShape({ properties: [...mergedProps.values()], indexSignature: mergedIndex }, decls);
      }

      return { allOf: nonEmpty.map((m) => compileType(m, decls)) };
    }

    case "union": {
      const strLits: { value: string; doc?: ParsedDoc }[] = [];
      const numLits: { value: number; doc?: ParsedDoc }[] = [];
      const boolLits: { value: boolean; doc?: ParsedDoc }[] = [];
      let hasNull = false;
      const others: UnionBranch[] = [];

      for (const b of node.branches) {
        if (b.type.kind === "literal" && typeof b.type.value === "string") {
          strLits.push({ value: b.type.value, doc: b.doc });
        } else if (b.type.kind === "literal" && typeof b.type.value === "number") {
          numLits.push({ value: b.type.value, doc: b.doc });
        } else if (b.type.kind === "literal" && typeof b.type.value === "boolean") {
          boolLits.push({ value: b.type.value, doc: b.doc });
        } else if (
          (b.type.kind === "primitive" && b.type.name === "null") ||
          (b.type.kind === "literal" && b.type.value === null)
        ) {
          hasNull = true;
        } else {
          others.push(b);
        }
      }

      // Pure string-literal enum
      if (strLits.length > 0 && numLits.length === 0 && boolLits.length === 0 && !hasNull && others.length === 0) {
        return compileLiteralBranches(strLits, "string");
      }

      // Pure number-literal enum
      if (numLits.length > 0 && strLits.length === 0 && boolLits.length === 0 && !hasNull && others.length === 0) {
        const allInt = numLits.every((x) => Number.isInteger(x.value));
        return compileLiteralBranches(numLits, allInt ? "integer" : "number");
      }

      // Pure boolean-literal union
      if (boolLits.length > 0 && strLits.length === 0 && numLits.length === 0 && !hasNull && others.length === 0) {
        return compileLiteralBranches(boolLits, "boolean");
      }

      // Mixed union -> anyOf
      const anyOf: JsonSchema[] = [];
      if (strLits.length > 0) {
        anyOf.push(compileLiteralBranches(strLits, "string"));
      }
      if (numLits.length > 0) {
        const allInt = numLits.every((x) => Number.isInteger(x.value));
        anyOf.push(compileLiteralBranches(numLits, allInt ? "integer" : "number"));
      }
      if (boolLits.length > 0) {
        anyOf.push(compileLiteralBranches(boolLits, "boolean"));
      }
      for (const b of others) {
        const compiled = compileType(b.type, decls);
        if (b.doc?.text) {
          anyOf.push({ ...docAnnotations(b.doc, false), ...compiled });
        } else {
          anyOf.push(compiled);
        }
      }
      if (hasNull) {
        anyOf.push({ type: "null" });
      }

      if (anyOf.length === 1) return anyOf[0]!;
      return { anyOf };
    }

    case "function":
      return {};
  }
}

function compileTypeWithDoc(node: TypeNode, doc: ParsedDoc | undefined, decls: Map<string, Decl>): JsonSchema {
  const ann = docAnnotations(doc, true);
  const base = compileType(node, decls, doc);
  const kind = semanticKindOf(node, decls);

  const constraints: JsonSchema = {};
  if (kind === "number") {
    Object.assign(constraints, extractNumericConstraints(doc));
  } else if (kind === "string") {
    Object.assign(constraints, extractStringConstraints(doc));
  } else if (kind === "array") {
    Object.assign(constraints, extractArrayConstraints(doc));
  }

  return { ...ann, ...base, ...constraints };
}

export function detectRootType(parsed: ParsedFile): string {
  // 1. Check banner metadata: `- Entry type: \`Foo\``
  if (parsed.bannerDoc?.text) {
    const m = /Entry type:\s*`(\w+)`/.exec(parsed.bannerDoc.text);
    if (m && parsed.decls.has(m[1]!)) {
      return m[1]!;
    }
  }
  // 2. Fallback: first exported declaration
  const first = parsed.order[0];
  if (!first) throw new Error("model.d.ts contains no exported interface or type declarations");
  return first;
}

/** Generates a complete JSON Schema 2020-12 object from a codec's `model.d.ts` source. */
export function generateSchemaForCodec(codecName: string, dtsSource: string): JsonSchema {
  const parsed = parseDts(dtsSource);
  const rootName = detectRootType(parsed);
  const reachable = collectReachable(rootName, parsed.decls);

  const allDefs: Record<string, JsonSchema> = {};
  for (const name of [...reachable].sort()) {
    const decl = parsed.decls.get(name)!;
    if (decl.kind === "interface") {
      const shape = resolveObjectShape(decl, parsed.decls)!;
      allDefs[name] = {
        ...docAnnotations(decl.doc, true),
        ...compileObjectShape(shape, parsed.decls),
      };
    } else {
      allDefs[name] = compileTypeWithDoc(decl.type, decl.doc, parsed.decls);
    }
  }

  // Keep only $defs actually referenced from the compiled root schema (drops defs flattened by object intersections)
  const usedDefs = new Set<string>([rootName]);
  const walkCompiled = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(walkCompiled);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (typeof rec.$ref === "string" && rec.$ref.startsWith("#/$defs/")) {
      const target = rec.$ref.slice("#/$defs/".length);
      if (!usedDefs.has(target) && target in allDefs) {
        usedDefs.add(target);
        walkCompiled(allDefs[target]);
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k !== "$ref") walkCompiled(v);
    }
  };
  walkCompiled(allDefs[rootName]);

  const defs: Record<string, JsonSchema> = {};
  for (const name of [...usedDefs].sort()) {
    defs[name] = allDefs[name]!;
  }

  const rootDecl = parsed.decls.get(rootName)!;
  const bannerSummary = parsed.bannerDoc?.text
    ? firstSentence(parsed.bannerDoc.text)
    : undefined;
  const description = rootDecl.doc?.text || bannerSummary || `Input model for the ${codecName} codec.`;

  return {
    $schema: SCHEMA_DRAFT,
    $id: `${SCHEMA_BASE}/${codecName}/model.schema.json`,
    $comment: `Derived from codecs/${codecName}/model.d.ts by tools/gen-schema.ts. Do not edit by hand; model.d.ts is normative.`,
    title: `${codecName} model`,
    description,
    $ref: `#/$defs/${rootName}`,
    $defs: defs,
  };
}

/** Lists all codecs in `codecs/` that contain a `model.d.ts` file, sorted alphabetically. */
export function discoverCodecs(root: string = REPO_ROOT): string[] {
  const codecsDir = join(root, "codecs");
  if (!existsSync(codecsDir)) return [];
  return readdirSync(codecsDir)
    .filter((name) => existsSync(join(codecsDir, name, "model.d.ts")))
    .sort();
}

export interface RunGenSchemasResult {
  ok: boolean;
  codecs: string[];
  stale: string[];
  errors: string[];
}

/**
 * Generates or checks `codecs/<name>/model.schema.json` across all 15 codecs.
 * - For the 14 non-`cycle-log` codecs: generates from `model.d.ts` (writes when `write: true`).
 * - For `cycle-log`: verifies freshness against `codecs/cycle-log/make-schema.ts` without overwriting it.
 */
export async function runGenSchemas(opts: {
  write?: boolean;
  root?: string;
} = {}): Promise<RunGenSchemasResult> {
  const write = opts.write ?? false;
  const root = opts.root ?? REPO_ROOT;
  const codecs = discoverCodecs(root);
  const stale: string[] = [];
  const errors: string[] = [];

  for (const name of codecs) {
    const schemaPath = join(root, "codecs", name, "model.schema.json");
    const relSchema = relative(root, schemaPath);

    if (name === "cycle-log") {
      try {
        const makeSchema = await import("../codecs/cycle-log/make-schema.ts");
        const expected = JSON.stringify(makeSchema.buildSchema(), null, 2) + "\n";
        if (!existsSync(schemaPath)) {
          stale.push(`${relSchema} (missing; run \`bun codecs/cycle-log/make-schema.ts --write\`)`);
        } else {
          const actual = readFileSync(schemaPath, "utf8");
          if (actual !== expected) {
            stale.push(`${relSchema} (stale; run \`bun codecs/cycle-log/make-schema.ts --write\`)`);
          }
        }
      } catch (e) {
        errors.push(`${relSchema}: failed to verify via make-schema.ts (${(e as Error).message})`);
      }
      continue;
    }

    try {
      const dtsPath = join(root, "codecs", name, "model.d.ts");
      const dtsSrc = readFileSync(dtsPath, "utf8");
      const schema = generateSchemaForCodec(name, dtsSrc);
      const expected = JSON.stringify(schema, null, 2) + "\n";

      if (write) {
        if (!existsSync(schemaPath) || readFileSync(schemaPath, "utf8") !== expected) {
          writeFileSync(schemaPath, expected);
        }
      } else {
        if (!existsSync(schemaPath)) {
          stale.push(`${relSchema} (missing; run \`bun run schemas:gen\`)`);
        } else {
          const actual = readFileSync(schemaPath, "utf8");
          if (actual !== expected) {
            stale.push(`${relSchema} (stale; run \`bun run schemas:gen\`)`);
          }
        }
      }
    } catch (e) {
      errors.push(`${relSchema}: ${(e as Error).message}`);
    }
  }

  return {
    ok: stale.length === 0 && errors.length === 0,
    codecs,
    stale,
    errors,
  };
}

if (import.meta.main) {
  const args = new Set(Bun.argv.slice(2));
  const write = args.has("--write");
  const t0 = performance.now();
  const res = await runGenSchemas({ write, root: REPO_ROOT });
  const elapsed = ((performance.now() - t0) / 1000).toFixed(2);

  if (!res.ok) {
    const mode = write ? "write" : "check";
    console.error(`schemas:${mode} FAILED (${res.stale.length} stale, ${res.errors.length} error(s)) in ${elapsed}s:`);
    for (const s of res.stale) console.error(`  - ${s}`);
    for (const e of res.errors) console.error(`  - ERROR: ${e}`);
    process.exit(1);
  }

  console.log(
    `schemas:${write ? "gen" : "check"} OK: ${res.codecs.length}/${res.codecs.length} codecs verified [${elapsed}s]`,
  );
}
