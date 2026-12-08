// Zero-dependency build-time syntax highlighter and code-block component.
// Every tokenizer scans raw source text in a single pass and escapes each emitted token via
// escHtml(), so emitted HTML spans are never re-parsed and textContent round-trips verbatim.

export interface HighlightResult {
  html: string;
  lang: string;
  label: string;
}

export interface CodeBlockOptions {
  filename?: string;
  className?: string;
  copyable?: boolean;
}

const escHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function unescapeHtml(s: string): string {
  return s.replace(/&(?:amp|lt|gt|quot|apos|#39|#x27|#x2f|#47|#\d+|#x[0-9a-f]+);/gi, (ent) => {
    const low = ent.toLowerCase();
    if (low === "&amp;") return "&";
    if (low === "&lt;") return "<";
    if (low === "&gt;") return ">";
    if (low === "&quot;") return '"';
    if (low === "&apos;" || low === "&#39;" || low === "&#x27;") return "'";
    if (low === "&#x2f;" || low === "&#47;") return "/";
    if (low.startsWith("&#x")) return String.fromCodePoint(parseInt(low.slice(3, -1), 16));
    if (low.startsWith("&#")) return String.fromCodePoint(parseInt(low.slice(2, -1), 10));
    return ent;
  });
}

const span = (cls: string, text: string): string => `<span class="${cls}">${escHtml(text)}</span>`;

type CanonicalLang = "ts" | "js" | "json" | "bash" | "rust" | "toml" | "wire" | "text";

const LANG_LABELS: Record<CanonicalLang, string> = {
  ts: "TypeScript",
  js: "JavaScript",
  json: "JSON",
  bash: "Shell",
  rust: "Rust",
  toml: "TOML",
  wire: "Wire format",
  text: "",
};

function normalizeLang(lang?: string): CanonicalLang | null {
  if (!lang) return null;
  const k = lang.trim().toLowerCase();
  if (!k) return null;
  switch (k) {
    case "ts":
    case "typescript":
    case "tsx":
      return "ts";
    case "js":
    case "javascript":
    case "mjs":
    case "cjs":
    case "jsx":
      return "js";
    case "json":
    case "jsonc":
      return "json";
    case "bash":
    case "sh":
    case "shell":
    case "zsh":
      return "bash";
    case "rust":
    case "rs":
      return "rust";
    case "toml":
      return "toml";
    case "wire":
      return "wire";
    case "text":
    case "plain":
    case "txt":
      return "text";
    default:
      return "text";
  }
}

/* ---------------- Conservative auto-detection ---------------- */

function isDirectoryTree(code: string): boolean {
  const t = code.trim();
  return /^[a-z0-9_.-]+\/(?:<[^>]+>\/)?\s*\n\s{2,}[A-Za-z0-9_.<-]/i.test(t);
}

export function isWireLayout(code: string): boolean {
  if (!code.trim()) return false;
  if (/[┌┐└┘├┤┬┴┼]/.test(code)) return false;
  if (isDirectoryTree(code)) return false;
  if (/\b0x[0-9a-fA-F]{2,}\b/.test(code)) {
    if (/\|\|/.test(code) || /\b(?:bytes?|bits?|len|tag|sentinel|header|magic|codec_ref|codec_id|alg_id|key_ref|bind_kind|sig_len)\b/i.test(code) || /\(\d+\s*B\)/.test(code)) {
      return true;
    }
  }
  if (/\bbits?\s+\d+\.\.\d+\b/.test(code)) return true;
  if (/\bcodec_id\b/.test(code)) return true;
  if (/"[^"\n]*\\0"/.test(code) && /\|\|/.test(code)) return true;
  if (/^\[[^\]\n]+\(\d+\s*B\)\]/m.test(code)) return true;
  return false;
}

function looksLikeJson(trimmed: string): boolean {
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    // Allow JSON with comments or ellipses if it clearly has quoted key/value pairs
    if (trimmed.startsWith("{") && /"[A-Za-z0-9_$-]+"\s*:/.test(trimmed) && /[}\]]\s*$/.test(trimmed)) {
      return true;
    }
    return false;
  }
}

export function detectLanguage(code: string): CanonicalLang {
  const trimmed = code.trim();
  if (!trimmed) return "text";
  if (looksLikeJson(trimmed)) return "json";
  if (/^(?:import\s|export\s|const\s|let\s|async\s+function\b|function\s|interface\s|type\s+[A-Z]|declare\s)/.test(trimmed)) {
    return "ts";
  }
  if (/^(?:curl|bun|node|cargo|git|wasm-opt|npm|npx|sh|bash)\s|^R4_DEFINITIONS=|^#!\//.test(trimmed)) {
    return "bash";
  }
  if (/^(?:#!\[|#\[|pub\s+(?:fn|struct|enum|mod|use)\b|fn\s+[a-z_]|use\s+[a-z_][a-z0-9_]*::)/.test(trimmed)) {
    return "rust";
  }
  if (isWireLayout(code)) return "wire";
  return "text";
}

/* ---------------- Comment helper (JSDoc @tags) ---------------- */

function highlightBlockComment(raw: string): string {
  if (!raw.startsWith("/**")) return span("tok-cmt", raw);
  let out = "";
  const re = /(^|[\s*])(@[a-zA-Z_][a-zA-Z0-9_-]*)/gm;
  let last = 0;
  for (const m of raw.matchAll(re)) {
    const start = m.index! + m[1]!.length;
    if (start > last) out += escHtml(raw.slice(last, start));
    out += span("tok-attr", m[2]!);
    last = start + m[2]!.length;
  }
  if (last < raw.length) out += escHtml(raw.slice(last));
  return `<span class="tok-cmt">${out}</span>`;
}

/* ---------------- TypeScript / JavaScript tokenizer ---------------- */

const TS_KEYWORDS = new Set([
  "import", "export", "from", "as", "default", "const", "let", "var",
  "function", "async", "await", "return", "if", "else", "for", "of", "in",
  "while", "do", "switch", "case", "break", "continue", "try", "catch",
  "finally", "throw", "new", "typeof", "instanceof", "void", "delete",
  "class", "extends", "implements", "super", "this", "static", "get", "set",
  "yield", "interface", "type", "enum", "readonly", "namespace", "declare",
  "abstract", "public", "private", "protected", "override", "keyof", "infer",
  "is", "asserts", "satisfies", "module",
]);

const TS_LITERALS = new Set(["true", "false", "null", "undefined", "NaN", "Infinity"]);

const TS_PRIM_TYPES = new Set(["string", "number", "boolean", "bigint", "symbol", "any", "unknown", "never", "object"]);

const TS_UPPER_TYPES = new Set(["URL", "JSON", "Intl", "Math", "HTML", "SVG", "DOM", "FHIR", "ID"]);

const TS_REGEX_PRECEDING_KW = new Set([
  "return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "yield", "await", "else", "do",
]);

const TS_KEY_PRECEDING = new Set(["", "{", ",", ";", "}", "readonly", "public", "private", "protected", "newline"]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isPascalType(word: string): boolean {
  return TS_UPPER_TYPES.has(word) || /^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$/.test(word);
}

function scanQuoted(src: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n") return i;
    i++;
  }
  return src.length;
}

function scanRegex(src: string, start: number): number | null {
  let i = start + 1;
  if (i >= src.length || src[i] === "/" || src[i] === "*") return null;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\") {
      if (i + 1 >= src.length || src[i + 1] === "\n") return null;
      i += 2;
      continue;
    }
    if (ch === "\n") return null;
    if (ch === "[") {
      inClass = true;
      i++;
      continue;
    }
    if (ch === "]" && inClass) {
      inClass = false;
      i++;
      continue;
    }
    if (ch === "/" && !inClass) {
      i++;
      while (i < src.length && /[dgimsuvy]/.test(src[i]!)) i++;
      return i;
    }
    i++;
  }
  return null;
}

function scanTsNumber(src: string, start: number): number {
  const slice = src.slice(start);
  const m = /^(?:0[xX][0-9a-fA-F][0-9a-fA-F_]*n?|0[bB][01][01_]*n?|0[oO][0-7][0-7_]*n?|(?:\d[\d_]*(?:\.[\d_]+)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?)/.exec(slice);
  return m ? start + m[0].length : start + 1;
}

function tokenizeTsRange(src: string, start: number, end: number, isTs: boolean, stopAtCloseBrace = false): { html: string; next: number } {
  let out = "";
  let i = start;
  let prevSig = "";
  let prevWasNewline = true;
  let braceDepth = 0;

  while (i < end) {
    const ch = src[i]!;

    if (stopAtCloseBrace && ch === "}" && braceDepth === 0) {
      return { html: out, next: i };
    }

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      let j = i;
      let sawNl = false;
      while (j < end && (src[j] === " " || src[j] === "\t" || src[j] === "\r" || src[j] === "\n")) {
        if (src[j] === "\n") sawNl = true;
        j++;
      }
      out += src.slice(i, j);
      if (sawNl) prevWasNewline = true;
      i = j;
      continue;
    }

    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      let j = i + 2;
      while (j < end && src[j] !== "\n") j++;
      out += span("tok-cmt", src.slice(i, j));
      i = j;
      continue;
    }

    // Block / JSDoc comment
    if (ch === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      const j = close >= 0 && close + 2 <= end ? close + 2 : end;
      out += highlightBlockComment(src.slice(i, j));
      i = j;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'") {
      const j = Math.min(end, scanQuoted(src, i, ch));
      out += span("tok-str", src.slice(i, j));
      prevSig = "val";
      prevWasNewline = false;
      i = j;
      continue;
    }

    // Template literal with ${...} interpolation
    if (ch === "`") {
      let j = i + 1;
      let chunkStart = i;
      while (j < end) {
        if (src[j] === "\\") {
          j += 2;
          continue;
        }
        if (src[j] === "`") {
          out += span("tok-str", src.slice(chunkStart, j + 1));
          j++;
          chunkStart = j;
          break;
        }
        if (src[j] === "$" && src[j + 1] === "{") {
          if (j > chunkStart) out += span("tok-str", src.slice(chunkStart, j));
          out += span("tok-op", "${");
          const inner = tokenizeTsRange(src, j + 2, end, isTs, true);
          out += inner.html;
          j = inner.next;
          if (j < end && src[j] === "}") {
            out += span("tok-op", "}");
            j++;
          }
          chunkStart = j;
          continue;
        }
        j++;
      }
      if (j >= end && chunkStart < end) {
        out += span("tok-str", src.slice(chunkStart, end));
        j = end;
      }
      prevSig = "val";
      prevWasNewline = false;
      i = j;
      continue;
    }

    // Regex literal
    if (ch === "/") {
      const allowRegex =
        prevSig === "" ||
        prevSig === "op" ||
        prevSig === "(" ||
        prevSig === "[" ||
        prevSig === "{" ||
        prevSig === "," ||
        prevSig === ";" ||
        prevSig === ":" ||
        prevSig === "?" ||
        TS_REGEX_PRECEDING_KW.has(prevSig);
      if (allowRegex) {
        const j = scanRegex(src, i);
        if (j !== null && j <= end) {
          out += span("tok-str", src.slice(i, j));
          prevSig = "val";
          prevWasNewline = false;
          i = j;
          continue;
        }
      }
    }

    // Numbers
    if (isDigit(ch) || (ch === "." && i + 1 < end && isDigit(src[i + 1]!))) {
      const j = Math.min(end, scanTsNumber(src, i));
      out += span("tok-num", src.slice(i, j));
      prevSig = "val";
      prevWasNewline = false;
      i = j;
      continue;
    }

    // Identifiers, keywords, types, functions, property keys
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < end && isIdentPart(src[j]!)) j++;
      const word = src.slice(i, j);

      // Look ahead past spaces/tabs
      let k = j;
      while (k < end && (src[k] === " " || src[k] === "\t")) k++;
      const nextCh = k < end ? src[k]! : "";
      const nextTwo = src.slice(k, k + 2);
      const isKeyPos =
        (nextCh === ":" && nextTwo !== "::") ||
        (isTs && nextTwo === "?:");

      if (prevSig === ".") {
        if (nextCh === "(") out += span("tok-fn", word);
        else out += escHtml(word);
        prevSig = "val";
      } else if (isKeyPos && (TS_KEY_PRECEDING.has(prevSig) || prevWasNewline) && prevSig !== "?" && prevSig !== "case") {
        out += span("tok-key", word);
        prevSig = "val";
      } else if (TS_KEYWORDS.has(word)) {
        out += span("tok-kw", word);
        prevSig = word;
      } else if (TS_LITERALS.has(word)) {
        out += span("tok-num", word);
        prevSig = "val";
      } else if (isTs && TS_PRIM_TYPES.has(word)) {
        out += span("tok-ty", word);
        prevSig = "val";
      } else if (isPascalType(word)) {
        out += span("tok-ty", word);
        prevSig = "val";
      } else if (nextCh === "(") {
        out += span("tok-fn", word);
        prevSig = "val";
      } else {
        out += escHtml(word);
        prevSig = "val";
      }
      prevWasNewline = false;
      i = j;
      continue;
    }

    // Multi-char operators
    const three = src.slice(i, i + 3);
    if (three === "===" || three === "!==" || three === "..." || three === ">>>" || three === "??=" || three === "&&=" || three === "||=") {
      out += span("tok-op", three);
      prevSig = "op";
      prevWasNewline = false;
      i += 3;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (
      two === "=>" || two === "==" || two === "!=" || two === "<=" || two === ">=" ||
      two === "&&" || two === "||" || two === "??" || two === "?." || two === "++" ||
      two === "--" || two === "<<" || two === ">>" || two === "+=" || two === "-=" ||
      two === "*=" || two === "/=" || two === "%=" || two === "|=" || two === "&=" ||
      two === "^=" || two === "**"
    ) {
      out += span("tok-op", two);
      prevSig = two === "?." ? "." : "op";
      prevWasNewline = false;
      i += 2;
      continue;
    }

    // Single-char operators & punctuation
    if ("+-*/%=<>!&|^~?:;,.{}()[]".includes(ch)) {
      if (ch === "{") braceDepth++;
      else if (ch === "}" && braceDepth > 0) braceDepth--;
      out += span("tok-op", ch);
      prevSig = "([{},;:?.".includes(ch) ? ch : ch === ")" || ch === "]" ? "val" : "op";
      prevWasNewline = false;
      i++;
      continue;
    }

    out += escHtml(ch);
    prevWasNewline = false;
    i++;
  }

  return { html: out, next: i };
}

function tokenizeTs(code: string, isTs: boolean): string {
  return tokenizeTsRange(code, 0, code.length, isTs, false).html;
}

/* ---------------- JSON / JSONC tokenizer ---------------- */

function tokenizeJson(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i]!;

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      let j = i + 1;
      while (j < n && (code[j] === " " || code[j] === "\t" || code[j] === "\r" || code[j] === "\n")) j++;
      out += code.slice(i, j);
      i = j;
      continue;
    }

    if (ch === "/" && code[i + 1] === "/") {
      let j = i + 2;
      while (j < n && code[j] !== "\n") j++;
      out += span("tok-cmt", code.slice(i, j));
      i = j;
      continue;
    }

    if (ch === "/" && code[i + 1] === "*") {
      const close = code.indexOf("*/", i + 2);
      const j = close >= 0 ? close + 2 : n;
      out += span("tok-cmt", code.slice(i, j));
      i = j;
      continue;
    }

    if (ch === '"') {
      const j = scanQuoted(code, i, '"');
      let k = j;
      while (k < n && (code[k] === " " || code[k] === "\t" || code[k] === "\r" || code[k] === "\n")) k++;
      out += span(code[k] === ":" ? "tok-key" : "tok-str", code.slice(i, j));
      i = j;
      continue;
    }

    if (ch === "-" || isDigit(ch)) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(code.slice(i));
      if (m) {
        out += span("tok-num", m[0]);
        i += m[0].length;
        continue;
      }
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < n && isIdentPart(code[j]!)) j++;
      const word = code.slice(i, j);
      if (word === "true" || word === "false" || word === "null") {
        out += span("tok-num", word);
      } else {
        out += escHtml(word);
      }
      i = j;
      continue;
    }

    if ("{}[],:".includes(ch)) {
      out += span("tok-op", ch);
      i++;
      continue;
    }

    out += escHtml(ch);
    i++;
  }

  return out;
}

/* ---------------- Bash / Shell tokenizer ---------------- */

const BASH_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "in", "do", "done",
  "while", "until", "case", "esac", "function", "export", "local", "unset",
]);

function tokenizeBashDoubleQuoted(raw: string): string {
  // Highlight $VAR / ${...} inside double-quoted strings
  let out = "";
  let i = 0;
  let chunkStart = 0;
  while (i < raw.length) {
    if (raw[i] === "\\") {
      i += 2;
      continue;
    }
    if (raw[i] === "$" && i + 1 < raw.length && (raw[i + 1] === "{" || isIdentStart(raw[i + 1]!) || /[0-9@*?#!]/.test(raw[i + 1]!))) {
      if (i > chunkStart) out += span("tok-str", raw.slice(chunkStart, i));
      let j = i + 1;
      if (raw[j] === "{") {
        j++;
        while (j < raw.length && raw[j] !== "}") j++;
        if (j < raw.length) j++;
      } else if (isIdentStart(raw[j]!)) {
        while (j < raw.length && isIdentPart(raw[j]!)) j++;
      } else {
        j++;
      }
      out += span("tok-attr", raw.slice(i, j));
      i = j;
      chunkStart = j;
      continue;
    }
    i++;
  }
  if (chunkStart < raw.length) out += span("tok-str", raw.slice(chunkStart));
  return out;
}

function tokenizeBash(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  let atCmd = true;
  let afterWs = true;

  while (i < n) {
    const ch = code[i]!;

    // Newline resets command position unless preceded by line continuation
    if (ch === "\n") {
      out += "\n";
      atCmd = true;
      afterWs = true;
      i++;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      let j = i + 1;
      while (j < n && (code[j] === " " || code[j] === "\t" || code[j] === "\r")) j++;
      out += code.slice(i, j);
      afterWs = true;
      i = j;
      continue;
    }

    // Line continuation backslash
    if (ch === "\\" && (code[i + 1] === "\n" || (code[i + 1] === "\r" && code[i + 2] === "\n"))) {
      const step = code[i + 1] === "\r" ? 3 : 2;
      out += span("tok-op", "\\") + code.slice(i + 1, i + step);
      afterWs = true;
      i += step;
      continue;
    }

    // Comment
    if (ch === "#" && afterWs) {
      let j = i + 1;
      while (j < n && code[j] !== "\n") j++;
      out += span("tok-cmt", code.slice(i, j));
      i = j;
      continue;
    }

    // Single-quoted string
    if (ch === "'") {
      let j = i + 1;
      while (j < n && code[j] !== "'") j++;
      if (j < n) j++;
      out += span("tok-str", code.slice(i, j));
      atCmd = false;
      afterWs = false;
      i = j;
      continue;
    }

    // Double-quoted string
    if (ch === '"') {
      const j = scanQuoted(code, i, '"');
      out += tokenizeBashDoubleQuoted(code.slice(i, j));
      atCmd = false;
      afterWs = false;
      i = j;
      continue;
    }

    // Operators, pipes, redirects
    const two = code.slice(i, i + 2);
    if (two === "&&" || two === "||" || two === ">>" || two === "<<" || two === "2>" || two === "&>") {
      out += span("tok-op", two);
      if (two === "&&" || two === "||") atCmd = true;
      afterWs = false;
      i += 2;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === "(" || ch === ")" || ch === ">" || ch === "<") {
      out += span("tok-op", ch);
      if (ch === "|" || ch === ";" || ch === "(") atCmd = true;
      afterWs = false;
      i++;
      continue;
    }

    // Variable expansion $VAR / ${...}
    if (ch === "$" && i + 1 < n && (code[i + 1] === "{" || isIdentStart(code[i + 1]!) || /[0-9@*?#!]/.test(code[i + 1]!))) {
      let j = i + 1;
      if (code[j] === "{") {
        j++;
        while (j < n && code[j] !== "}" && code[j] !== "\n") j++;
        if (j < n && code[j] === "}") j++;
      } else if (isIdentStart(code[j]!)) {
        while (j < n && isIdentPart(code[j]!)) j++;
      } else {
        j++;
      }
      out += span("tok-attr", code.slice(i, j));
      atCmd = false;
      afterWs = false;
      i = j;
      continue;
    }

    // URL
    if (afterWs && (code.startsWith("https://", i) || code.startsWith("http://", i))) {
      let j = i;
      while (j < n && !/[\s"'<>|;&()]/.test(code[j]!)) j++;
      out += span("tok-str", code.slice(i, j));
      atCmd = false;
      afterWs = false;
      i = j;
      continue;
    }

    // Env var assignment at command position: FOO=bar
    if (atCmd && afterWs) {
      const envM = /^([A-Za-z_][A-Za-z0-9_]*)(=)/.exec(code.slice(i));
      if (envM) {
        out += span("tok-attr", envM[1]!) + span("tok-op", "=");
        i += envM[0].length;
        // Consume unquoted value if not starting with quote
        if (i < n && code[i] !== '"' && code[i] !== "'") {
          let j = i;
          while (j < n && !/[\s|;&()]/.test(code[j]!)) j++;
          if (j > i) out += escHtml(code.slice(i, j));
          i = j;
        }
        // Stay at command position so the command after env vars highlights as tok-cmd
        afterWs = false;
        continue;
      }
    }

    // CLI flag (--write, -o, --mvp-features)
    if (!atCmd && afterWs && ch === "-" && i + 1 < n && /[A-Za-z0-9-]/.test(code[i + 1]!)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_-]/.test(code[j]!)) j++;
      out += span("tok-attr", code.slice(i, j));
      afterWs = false;
      i = j;
      continue;
    }

    // Word token
    let j = i;
    while (j < n && !/[\s"'|;&()<>#]/.test(code[j]!)) j++;
    if (j === i) {
      out += escHtml(ch);
      i++;
      afterWs = false;
      continue;
    }
    const word = code.slice(i, j);
    if (atCmd) {
      if (BASH_KEYWORDS.has(word)) {
        out += span("tok-kw", word);
        atCmd = word === "then" || word === "do" || word === "else" || word === "elif";
      } else {
        out += span("tok-cmd", word);
        atCmd = false;
      }
    } else if (/^(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)$/.test(word)) {
      out += span("tok-num", word);
    } else {
      out += escHtml(word);
    }
    afterWs = false;
    i = j;
  }

  return out;
}

/* ---------------- Rust tokenizer ---------------- */

const RUST_KEYWORDS = new Set([
  "as", "async", "await", "break", "const", "continue", "crate", "dyn",
  "else", "enum", "extern", "fn", "for", "if", "impl", "in", "let", "loop",
  "match", "mod", "move", "mut", "pub", "ref", "return", "self", "static",
  "struct", "super", "trait", "type", "unsafe", "use", "where", "while", "union",
]);

const RUST_PRIM_TYPES = new Set([
  "u8", "u16", "u32", "u64", "u128", "usize",
  "i8", "i16", "i32", "i64", "i128", "isize",
  "f32", "f64", "bool", "char", "str", "Self",
]);

function scanRustBlockComment(src: string, start: number): number {
  let depth = 1;
  let i = start + 2;
  while (i < src.length && depth > 0) {
    if (src[i] === "/" && src[i + 1] === "*") {
      depth++;
      i += 2;
    } else if (src[i] === "*" && src[i + 1] === "/") {
      depth--;
      i += 2;
    } else {
      i++;
    }
  }
  return i;
}

function scanRustAttr(src: string, start: number): number {
  let i = start + (src[start + 1] === "!" ? 3 : 2); // past #[ or #![
  let depth = 1;
  while (i < src.length && depth > 0) {
    const ch = src[i]!;
    if (ch === '"') {
      i = scanQuoted(src, i, '"');
      continue;
    }
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    i++;
  }
  return i;
}

function tokenizeRust(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i]!;

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      let j = i + 1;
      while (j < n && (code[j] === " " || code[j] === "\t" || code[j] === "\r" || code[j] === "\n")) j++;
      out += code.slice(i, j);
      i = j;
      continue;
    }

    // Line / doc comments
    if (ch === "/" && code[i + 1] === "/") {
      let j = i + 2;
      while (j < n && code[j] !== "\n") j++;
      out += span("tok-cmt", code.slice(i, j));
      i = j;
      continue;
    }

    // Nested block comments
    if (ch === "/" && code[i + 1] === "*") {
      const j = scanRustBlockComment(code, i);
      out += span("tok-cmt", code.slice(i, j));
      i = j;
      continue;
    }

    // Attributes: #![no_std] or #[derive(...)]
    if (ch === "#" && (code[i + 1] === "[" || (code[i + 1] === "!" && code[i + 2] === "["))) {
      const j = scanRustAttr(code, i);
      out += span("tok-attr", code.slice(i, j));
      i = j;
      continue;
    }

    // Raw string: r#"..."# or br#"..."#
    if ((ch === "r" || (ch === "b" && code[i + 1] === "r")) && /^b?r#*"/.test(code.slice(i))) {
      const m = /^b?r(#*)"/.exec(code.slice(i))!;
      const closeSeq = '"' + m[1]!;
      const closeIdx = code.indexOf(closeSeq, i + m[0].length);
      const j = closeIdx >= 0 ? closeIdx + closeSeq.length : n;
      out += span("tok-str", code.slice(i, j));
      i = j;
      continue;
    }

    // Byte string b"..." or regular string "..."
    if (ch === '"' || (ch === "b" && code[i + 1] === '"')) {
      const qStart = ch === "b" ? i + 1 : i;
      const j = scanQuoted(code, qStart, '"');
      out += span("tok-str", code.slice(i, j));
      i = j;
      continue;
    }

    // Byte char b'...' / char literal '...' / lifetime 'a
    if (ch === "'" || (ch === "b" && code[i + 1] === "'")) {
      const charM = /^b?'(?:[^'\\\n]|\\(?:.|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}))'/.exec(code.slice(i));
      if (charM) {
        out += span("tok-str", charM[0]);
        i += charM[0].length;
        continue;
      }
      if (ch === "'") {
        const lifeM = /^'(?:static|[a-zA-Z_][a-zA-Z0-9_]*)/.exec(code.slice(i));
        if (lifeM) {
          out += span("tok-attr", lifeM[0]);
          i += lifeM[0].length;
          continue;
        }
      }
    }

    // Numbers with optional Rust type suffix
    if (isDigit(ch)) {
      const numM = /^(?:0x[0-9a-fA-F][0-9a-fA-F_]*|0b[01][01_]*|0o[0-7][0-7_]*|\d[\d_]*(?:\.(?!\.)[\d_]+)?(?:[eE][+-]?\d[\d_]*)?)(?:u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64)?/.exec(code.slice(i));
      if (numM) {
        out += span("tok-num", numM[0]);
        i += numM[0].length;
        continue;
      }
    }

    // Identifiers, keywords, types, macros, functions
    if (isIdentStart(ch) && ch !== "$") {
      let j = i + 1;
      while (j < n && isIdentPart(code[j]!) && code[j] !== "$") j++;
      const word = code.slice(i, j);
      if (code[j] === "!") {
        out += span("tok-fn", word + "!");
        i = j + 1;
        continue;
      }
      if (RUST_KEYWORDS.has(word)) {
        out += span("tok-kw", word);
      } else if (word === "true" || word === "false") {
        out += span("tok-num", word);
      } else if (RUST_PRIM_TYPES.has(word) || isPascalType(word)) {
        out += span("tok-ty", word);
      } else if (code[j] === "(" || code.startsWith("::<", j)) {
        out += span("tok-fn", word);
      } else {
        out += escHtml(word);
      }
      i = j;
      continue;
    }

    // Multi-char operators
    const three = code.slice(i, i + 3);
    if (three === "..=" || three === "<<=" || three === ">>=") {
      out += span("tok-op", three);
      i += 3;
      continue;
    }
    const two = code.slice(i, i + 2);
    if (
      two === "::" || two === "->" || two === "=>" || two === ".." ||
      two === "&&" || two === "||" || two === "==" || two === "!=" ||
      two === "<=" || two === ">=" || two === "<<" || two === ">>" ||
      two === "+=" || two === "-=" || two === "*=" || two === "/=" ||
      two === "%=" || two === "|=" || two === "&=" || two === "^="
    ) {
      out += span("tok-op", two);
      i += 2;
      continue;
    }

    if ("+-*/%=<>!&|^~?:;,.{}()[]".includes(ch)) {
      out += span("tok-op", ch);
      i++;
      continue;
    }

    out += escHtml(ch);
    i++;
  }

  return out;
}

/* ---------------- TOML tokenizer ---------------- */

function tokenizeToml(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  let lineStart = true;

  while (i < n) {
    const ch = code[i]!;

    if (ch === "\n") {
      out += "\n";
      lineStart = true;
      i++;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      let j = i + 1;
      while (j < n && (code[j] === " " || code[j] === "\t" || code[j] === "\r")) j++;
      out += code.slice(i, j);
      i = j;
      continue;
    }

    // Comment
    if (ch === "#") {
      let j = i + 1;
      while (j < n && code[j] !== "\n") j++;
      out += span("tok-cmt", code.slice(i, j));
      lineStart = false;
      i = j;
      continue;
    }

    // [section] or [[array.of.tables]] at line start
    if (lineStart && ch === "[") {
      const secM = /^(?:\[\[[^\n\]]+\]\]|\[[^\n\]]+\])/.exec(code.slice(i));
      if (secM) {
        out += span("tok-sec", secM[0]);
        lineStart = false;
        i += secM[0].length;
        continue;
      }
    }

    // Key at start of line (or dotted key) before '='
    if (lineStart) {
      const keyM = /^([A-Za-z0-9_.-]+|"[^"\n]*"|'[^'\n]*')(\s*=)/.exec(code.slice(i));
      if (keyM) {
        out += span("tok-key", keyM[1]!) + escHtml(keyM[2]!.slice(0, -1)) + span("tok-op", "=");
        lineStart = false;
        i += keyM[0].length;
        continue;
      }
    }

    // Multi-line strings
    if (code.startsWith('"""', i) || code.startsWith("'''", i)) {
      const delim = code.slice(i, i + 3);
      const close = code.indexOf(delim, i + 3);
      const j = close >= 0 ? close + 3 : n;
      out += span("tok-str", code.slice(i, j));
      lineStart = false;
      i = j;
      continue;
    }

    // Single-line strings (also handle inline-table keys before '=')
    if (ch === '"' || ch === "'") {
      const j = ch === '"' ? scanQuoted(code, i, '"') : (() => {
        let p = i + 1;
        while (p < n && code[p] !== "'" && code[p] !== "\n") p++;
        return p < n && code[p] === "'" ? p + 1 : p;
      })();
      let k = j;
      while (k < n && (code[k] === " " || code[k] === "\t")) k++;
      out += span(code[k] === "=" ? "tok-key" : "tok-str", code.slice(i, j));
      lineStart = false;
      i = j;
      continue;
    }

    // Inline table bare key before '=', booleans, or bare identifier
    if (isIdentStart(ch)) {
      const inlineKey = /^([A-Za-z0-9_.-]+)(\s*=)/.exec(code.slice(i));
      if (inlineKey) {
        out += span("tok-key", inlineKey[1]!) + escHtml(inlineKey[2]!.slice(0, -1)) + span("tok-op", "=");
        lineStart = false;
        i += inlineKey[0].length;
        continue;
      }
      let j = i + 1;
      while (j < n && isIdentPart(code[j]!)) j++;
      const word = code.slice(i, j);
      if (word === "true" || word === "false") {
        out += span("tok-num", word);
      } else {
        out += escHtml(word);
      }
      lineStart = false;
      i = j;
      continue;
    }

    // Numbers & ISO dates
    if (ch === "-" || ch === "+" || isDigit(ch)) {
      const numM = /^(?:0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?|[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)/.exec(code.slice(i));
      if (numM) {
        out += span("tok-num", numM[0]);
        lineStart = false;
        i += numM[0].length;
        continue;
      }
    }

    if ("=,{}[]".includes(ch)) {
      out += span("tok-op", ch);
      lineStart = false;
      i++;
      continue;
    }

    out += escHtml(ch);
    lineStart = false;
    i++;
  }

  return out;
}

/* ---------------- Wire format tokenizer ---------------- */

function tokenizeWire(code: string): string {
  let out = "";
  let i = 0;
  const n = code.length;
  let lineStart = true;

  while (i < n) {
    const ch = code[i]!;

    if (ch === "\n") {
      out += "\n";
      lineStart = true;
      i++;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r") {
      let j = i + 1;
      while (j < n && (code[j] === " " || code[j] === "\t" || code[j] === "\r")) j++;
      out += code.slice(i, j);
      i = j;
      continue;
    }

    // // comments or line-start # comments
    if ((ch === "/" && code[i + 1] === "/") || (ch === "#" && (lineStart || (i >= 2 && code[i - 1] === " " && code[i - 2] === " ")))) {
      let j = i;
      while (j < n && code[j] !== "\n") j++;
      out += span("tok-cmt", code.slice(i, j));
      lineStart = false;
      i = j;
      continue;
    }

    // Quoted domain tags ("shc2-sig-v1\0")
    if (ch === '"') {
      const j = scanQuoted(code, i, '"');
      out += span("tok-str", code.slice(i, j));
      lineStart = false;
      i = j;
      continue;
    }

    // Hex byte literals (0x80, 0x00) at word boundary
    const atWordStart = i === 0 || !isIdentPart(code[i - 1]!);
    if (atWordStart && ch === "0" && (code[i + 1] === "x" || code[i + 1] === "X")) {
      const m = /^0[xX][0-9a-fA-F]+\b/.exec(code.slice(i));
      if (m) {
        out += span("tok-num", m[0]);
        lineStart = false;
        i += m[0].length;
        continue;
      }
    }

    // Bit range headers (bits 0..7, bit 7) at word boundary
    if (atWordStart && (ch === "b" || ch === "B") && /^bits?\s+\d+(?:\.\.\d+)?\b/i.test(code.slice(i))) {
      const m = /^bits?\s+\d+(?:\.\.\d+)?\b/i.exec(code.slice(i))!;
      out += span("tok-sec", m[0]);
      lineStart = false;
      i += m[0].length;
      continue;
    }

    // Concatenation operator || and arrows ->
    if ((ch === "|" && code[i + 1] === "|") || (ch === "-" && code[i + 1] === ">")) {
      out += span("tok-op", code.slice(i, i + 2));
      lineStart = false;
      i += 2;
      continue;
    }

    // Plain run until next interesting character
    let j = i + 1;
    while (j < n && !' \t\r\n/"#|0bB-'.includes(code[j]!)) j++;
    out += escHtml(code.slice(i, j));
    lineStart = false;
    i = j;
  }

  return out;
}

/* ---------------- Public API ---------------- */

export function highlightCode(code: string, lang?: string): HighlightResult {
  const normalized = normalizeLang(lang);
  const resolved: CanonicalLang = normalized ?? detectLanguage(code);

  let html: string;
  switch (resolved) {
    case "ts":
      html = tokenizeTs(code, true);
      break;
    case "js":
      html = tokenizeTs(code, false);
      break;
    case "json":
      html = tokenizeJson(code);
      break;
    case "bash":
      html = tokenizeBash(code);
      break;
    case "rust":
      html = tokenizeRust(code);
      break;
    case "toml":
      html = tokenizeToml(code);
      break;
    case "wire":
      html = tokenizeWire(code);
      break;
    case "text":
      html = isWireLayout(code) ? tokenizeWire(code) : escHtml(code);
      break;
  }

  return {
    html,
    lang: resolved,
    label: LANG_LABELS[resolved],
  };
}

const COPY_BTN =
  `<button type="button" class="code-copy" aria-label="Copy code">` +
  `<svg class="ico-copy" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
  `<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/>` +
  `<path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"/>` +
  `</svg><span class="code-copy-lbl">Copy</span></button>`;

export function codeBlock(code: string, lang?: string, opts?: CodeBlockOptions): string {
  const { html, lang: resolvedLang, label } = highlightCode(code, lang);
  const filename = opts?.filename?.trim() ?? "";
  const copyable = opts?.copyable !== false;
  const extraClass = opts?.className ? ` ${opts.className.trim()}` : "";
  const hasLabel = Boolean(filename || label);
  const plainClass = !hasLabel ? " code-plain" : "";

  let labelHtml = "";
  if (filename && label) {
    labelHtml = `<span class="code-label"><span class="code-file">${escHtml(filename)}</span><span class="code-lang">${escHtml(label)}</span></span>`;
  } else if (filename) {
    labelHtml = `<span class="code-label"><span class="code-file">${escHtml(filename)}</span></span>`;
  } else if (label) {
    labelHtml = `<span class="code-label"><span class="code-lang code-lang-only">${escHtml(label)}</span></span>`;
  }

  const headHtml =
    hasLabel || copyable
      ? `<div class="code-head${!hasLabel ? " code-head-plain" : ""}">${labelHtml}${copyable ? COPY_BTN : ""}</div>`
      : "";

  const codeClass = resolvedLang && resolvedLang !== "text" ? ` class="language-${escHtml(resolvedLang)}"` : "";
  return `<div class="codeblock lang-${escHtml(resolvedLang)}${plainClass}${extraClass}">${headHtml}<pre tabindex="0"><code${codeClass}>${html}</code></pre></div>`;
}

const PRE_CODE_RE = /<pre(?:\s+tabindex="0")?><code(?:\s+class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/g;

export function enhanceCodeBlocks(html: string): string {
  return html.replace(PRE_CODE_RE, (_m, lang: string | undefined, inner: string) => {
    const raw = unescapeHtml(inner);
    const effectiveLang = lang && lang.trim().toLowerCase() === "text" && isWireLayout(raw) ? "wire" : lang;
    return codeBlock(raw, effectiveLang);
  });
}
