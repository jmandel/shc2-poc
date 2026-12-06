import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codeBlock, detectLanguage, enhanceCodeBlocks, highlightCode, unescapeHtml } from "./highlight.ts";
import { page } from "./layout.ts";
import { highlightTs } from "./model-page.ts";
import { checkSpecRetiredTerms, retiredTerms } from "./shared/terms.ts";

/** Extract plain textContent from highlighted HTML by stripping tags and unescaping entities. */
const textContent = (html: string): string => unescapeHtml(html.replace(/<[^>]+>/g, ""));

describe("highlightCode: TypeScript & JavaScript", () => {
  test("highlights keywords, types, functions, JSDoc @tags, template literals, regexes, numbers, and keys", () => {
    const src = `/**
 * Encode a card.
 * @param input Raw bytes
 * @example encode(buf)
 */
export async function encode(input: Uint8Array, limit = 0x80): Promise<string | null> {
  const re = /../g;
  const view = new DataView(input.buffer);
  const ratio = view.byteLength / 2;
  const opts = { ecLevel: "L", reduced: false, count: 42 };
  const msg = \`size=\${input.length + 1} (\${re.test("ab") ? "ok" : "no"})\`;
  return ratio > 0 ? msg : null;
}`;
    const res = highlightCode(src, "ts");
    expect(res.lang).toBe("ts");
    expect(res.label).toBe("TypeScript");
    expect(textContent(res.html)).toBe(src);

    // JSDoc comment with @param / @example attributes
    expect(res.html).toContain('<span class="tok-cmt">');
    expect(res.html).toContain('<span class="tok-attr">@param</span>');
    expect(res.html).toContain('<span class="tok-attr">@example</span>');

    // Keywords
    expect(res.html).toContain('<span class="tok-kw">export</span>');
    expect(res.html).toContain('<span class="tok-kw">async</span>');
    expect(res.html).toContain('<span class="tok-kw">function</span>');
    expect(res.html).toContain('<span class="tok-kw">const</span>');
    expect(res.html).toContain('<span class="tok-kw">new</span>');
    expect(res.html).toContain('<span class="tok-kw">return</span>');

    // Types & built-ins
    expect(res.html).toContain('<span class="tok-ty">Uint8Array</span>');
    expect(res.html).toContain('<span class="tok-ty">Promise</span>');
    expect(res.html).toContain('<span class="tok-ty">string</span>');
    expect(res.html).toContain('<span class="tok-ty">DataView</span>');

    // Numbers, hex, booleans, null
    expect(res.html).toContain('<span class="tok-num">0x80</span>');
    expect(res.html).toContain('<span class="tok-num">false</span>');
    expect(res.html).toContain('<span class="tok-num">42</span>');
    expect(res.html).toContain('<span class="tok-num">null</span>');

    // Regex literal vs division operator
    expect(res.html).toContain('<span class="tok-str">/../g</span>');
    expect(res.html).toContain('<span class="tok-op">/</span> <span class="tok-num">2</span>');

    // Property keys (and ternary branch NOT misclassified as key)
    expect(res.html).toContain('<span class="tok-key">ecLevel</span>');
    expect(res.html).toContain('<span class="tok-key">reduced</span>');
    expect(res.html).not.toContain('<span class="tok-key">msg</span>');

    // Template literal with interpolated expression
    expect(res.html).toContain('<span class="tok-str">`size=</span>');
    expect(res.html).toContain('<span class="tok-op">${</span>');
    expect(res.html).toContain('<span class="tok-fn">test</span>');
  });

  test("normalizes JS aliases and preserves ALL_CAPS constants as plain identifiers", () => {
    const src = `import { pack } from "./shc2.mjs";\nconst SITE = "https://lab.smarthealth.cards/";\nconst x = WebAssembly.instantiate(buf);`;
    const res = highlightCode(src, "mjs");
    expect(res.lang).toBe("js");
    expect(res.label).toBe("JavaScript");
    expect(textContent(res.html)).toBe(src);
    expect(res.html).toContain('<span class="tok-ty">WebAssembly</span>');
    expect(res.html).toContain('<span class="tok-fn">instantiate</span>');
    expect(res.html).not.toContain('<span class="tok-ty">SITE</span>');
  });

  test("backward-compatible highlightTs export from model-page works", () => {
    const src = `export interface CycleLog { readonly reduced?: boolean; }`;
    const html = highlightTs(src);
    expect(textContent(html)).toBe(src);
    expect(html).toContain('<span class="tok-kw">interface</span>');
    expect(html).toContain('<span class="tok-key">reduced</span>');
    expect(html).toContain('<span class="tok-ty">boolean</span>');
  });
});

describe("highlightCode: JSON & JSONC", () => {
  test("distinguishes JSON object keys from string values and highlights numbers/booleans/null", () => {
    const src = `{
  // comment
  "resourceType": "Bundle",
  "total": 42,
  "ratio": -3.14e2,
  "reduced": true,
  "deleted": false,
  "empty": null,
  "tags": ["alpha", "beta"]
}`;
    const res = highlightCode(src, "jsonc");
    expect(res.lang).toBe("json");
    expect(res.label).toBe("JSON");
    expect(textContent(res.html)).toBe(src);

    expect(res.html).toContain('<span class="tok-cmt">// comment</span>');
    expect(res.html).toContain('<span class="tok-key">&quot;resourceType&quot;</span>');
    expect(res.html).toContain('<span class="tok-str">&quot;Bundle&quot;</span>');
    expect(res.html).toContain('<span class="tok-str">&quot;alpha&quot;</span>');
    expect(res.html).toContain('<span class="tok-num">42</span>');
    expect(res.html).toContain('<span class="tok-num">-3.14e2</span>');
    expect(res.html).toContain('<span class="tok-num">true</span>');
    expect(res.html).toContain('<span class="tok-num">false</span>');
    expect(res.html).toContain('<span class="tok-num">null</span>');
  });
});

describe("highlightCode: Bash & Shell", () => {
  test("highlights commands, flags, env vars, URLs, variables, pipes, and comments", () => {
    const src = `# Fetch library and validate
R4_DEFINITIONS=<dir> PUBLISHER_JAR=<jar> bun run docs:check --write
curl -o shc2.mjs https://lab.smarthealth.cards/lib/shc2.js && node example.mjs "$HOME/\${USER}"`;
    const res = highlightCode(src, "sh");
    expect(res.lang).toBe("bash");
    expect(res.label).toBe("Shell");
    expect(textContent(res.html)).toBe(src);

    expect(res.html).toContain('<span class="tok-cmt"># Fetch library and validate</span>');
    expect(res.html).toContain('<span class="tok-attr">R4_DEFINITIONS</span>');
    expect(res.html).toContain('<span class="tok-attr">PUBLISHER_JAR</span>');
    expect(res.html).toContain('<span class="tok-cmd">bun</span>');
    expect(res.html).toContain('<span class="tok-attr">--write</span>');
    expect(res.html).toContain('<span class="tok-cmd">curl</span>');
    expect(res.html).toContain('<span class="tok-attr">-o</span>');
    expect(res.html).toContain('<span class="tok-str">https://lab.smarthealth.cards/lib/shc2.js</span>');
    expect(res.html).toContain('<span class="tok-op">&amp;&amp;</span>');
    expect(res.html).toContain('<span class="tok-cmd">node</span>');
    expect(res.html).toContain('<span class="tok-attr">$HOME</span>');
    expect(res.html).toContain('<span class="tok-attr">${USER}</span>');
  });
});

describe("highlightCode: Rust", () => {
  test("highlights attributes, lifetimes, raw strings, primitives, macros, and functions", () => {
    const src = `#![no_std]
//! Crate doc comment
#[derive(Debug, Clone)]
pub fn decode<'a>(buf: &'a [u8]) -> Result<usize, u32> {
    let tag = r#"shc2-sig-v1"#;
    let first: u8 = 0x80u8;
    let _c = 'x';
    let v = vec![first, 1_024u32 as u8];
    Ok(tag.len() + v.len())
}`;
    const res = highlightCode(src, "rs");
    expect(res.lang).toBe("rust");
    expect(res.label).toBe("Rust");
    expect(textContent(res.html)).toBe(src);

    expect(res.html).toContain('<span class="tok-attr">#![no_std]</span>');
    expect(res.html).toContain('<span class="tok-cmt">//! Crate doc comment</span>');
    expect(res.html).toContain('<span class="tok-attr">#[derive(Debug, Clone)]</span>');
    expect(res.html).toContain('<span class="tok-kw">pub</span>');
    expect(res.html).toContain('<span class="tok-kw">fn</span>');
    expect(res.html).toContain('<span class="tok-attr">&#39;a</span>');
    expect(res.html).toContain('<span class="tok-ty">u8</span>');
    expect(res.html).toContain('<span class="tok-ty">Result</span>');
    expect(res.html).toContain('<span class="tok-ty">usize</span>');
    expect(res.html).toContain('<span class="tok-str">r#&quot;shc2-sig-v1&quot;#</span>');
    expect(res.html).toContain('<span class="tok-num">0x80u8</span>');
    expect(res.html).toContain('<span class="tok-str">&#39;x&#39;</span>');
    expect(res.html).toContain('<span class="tok-fn">vec!</span>');
    expect(res.html).toContain('<span class="tok-fn">len</span>');
  });
});

describe("highlightCode: TOML", () => {
  test("highlights sections, keys, strings, booleans, numbers, and comments", () => {
    const src = `# Profile settings
[profile.release]
opt-level = "z"
lto = true
codegen-units = 1
[[bin]]
name = "codec"`;
    const res = highlightCode(src, "toml");
    expect(res.lang).toBe("toml");
    expect(res.label).toBe("TOML");
    expect(textContent(res.html)).toBe(src);

    expect(res.html).toContain('<span class="tok-cmt"># Profile settings</span>');
    expect(res.html).toContain('<span class="tok-sec">[profile.release]</span>');
    expect(res.html).toContain('<span class="tok-sec">[[bin]]</span>');
    expect(res.html).toContain('<span class="tok-key">opt-level</span>');
    expect(res.html).toContain('<span class="tok-str">&quot;z&quot;</span>');
    expect(res.html).toContain('<span class="tok-num">true</span>');
    expect(res.html).toContain('<span class="tok-num">1</span>');
  });
});

describe("highlightCode: Wire format & plain text", () => {
  test("highlights hex bytes, domain tags, concat operators, bit headers, and comments in wire layouts", () => {
    const src = `// Signed envelope
0x80 0x00 0x02 || alg_id(1 B) || "shc2-sig-v1\\0"
bits 0..7 -> header`;
    const res = highlightCode(src, "wire");
    expect(res.lang).toBe("wire");
    expect(res.label).toBe("Wire format");
    expect(textContent(res.html)).toBe(src);

    expect(res.html).toContain('<span class="tok-cmt">// Signed envelope</span>');
    expect(res.html).toContain('<span class="tok-num">0x80</span>');
    expect(res.html).toContain('<span class="tok-op">||</span>');
    expect(res.html).toContain('<span class="tok-str">&quot;shc2-sig-v1\\0&quot;</span>');
    expect(res.html).toContain('<span class="tok-sec">bits 0..7</span>');
    expect(res.html).toContain('<span class="tok-op">-&gt;</span>');
  });

  test("keeps ASCII box diagrams clean without syntax noise", () => {
    const diagram = `Unsigned card:
┌───────────────────────────────────────────┬─────────────┐
│ card_body = codec_ref || codec_input      │ check (2 B) │
└───────────────────────────────────────────┴─────────────┘`;
    const res = highlightCode(diagram);
    expect(res.lang).toBe("text");
    expect(res.label).toBe("");
    expect(res.html).not.toContain("<span");
    expect(textContent(res.html)).toBe(diagram);
  });
});

describe("detectLanguage: conservative auto-detection for untagged blocks", () => {
  test("detects JSON, TS, Bash, Rust, Wire format, and falls back to plain text", () => {
    expect(detectLanguage(`{"bleeding": [{"date": "2026-01-01", "value": "light"}]}`)).toBe("json");
    expect(detectLanguage(`import { pack } from "./shc2.mjs";`)).toBe("ts");
    expect(detectLanguage(`interface Foo { bar: string; }`)).toBe("ts");
    expect(detectLanguage(`curl -o shc2.mjs https://example.com/lib.js`)).toBe("bash");
    expect(detectLanguage(`R4_DEFINITIONS=/tmp bun test`)).toBe("bash");
    expect(detectLanguage(`#![no_std]\npub fn shc_decode() {}`)).toBe("rust");
    expect(detectLanguage(`0x80 0x00 0x01 || iss_len(1 B) || salt(16 B)`)).toBe("wire");
    expect(detectLanguage(`bits 0..3: version`)).toBe("wire");
    expect(detectLanguage(`codecs/<name>/\n  README.md   Overview\n  codec.json  Manifest`)).toBe("text");
    expect(detectLanguage(`just plain prose notes`)).toBe("text");
  });
});

describe("XSS safety & HTML entity round-trip", () => {
  test("escapes dangerous HTML across all languages without leaking raw tags", () => {
    const payload = `<script>alert("xss" & '1')</script>`;
    for (const lang of ["ts", "js", "json", "bash", "rust", "toml", "wire", "text"]) {
      const { html } = highlightCode(payload, lang);
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("</script>");
      // Removing only our known token spans must leave zero raw '<' or '>' characters
      const withoutTokenSpans = html.replace(/<span class="tok-[a-z]+">|<\/span>/g, "");
      expect(withoutTokenSpans).not.toContain("<");
      expect(withoutTokenSpans).not.toContain(">");
      expect(withoutTokenSpans).toContain("&lt;script&gt;");
      expect(textContent(html)).toBe(payload);
    }
  });

  test("enhanceCodeBlocks preserves exact plain-text content including double-escaped entities", () => {
    const samples = [
      { lang: "ts", code: `const ok = a < b && c > d && s === "&lt;raw&gt;";\n` },
      { lang: "json", code: `{"html": "<img src=x onerror=alert(1)>", "n": 1}\n` },
      { lang: "bash", code: `R4_DEFINITIONS=<dir> bun run docs:check --write\n` },
      { lang: undefined, code: `0x80 0x00 0x02 || "shc2-sig-v1\\0"\n` },
      { lang: undefined, code: `┌────┐\n│ hi │\n└────┘\n` },
    ];
    for (const s of samples) {
      const md = "```" + (s.lang ?? "") + "\n" + s.code + "```";
      const rendered = Bun.markdown.html(md);
      const enhanced = enhanceCodeBlocks(rendered);
      expect(enhanced).toContain('class="codeblock ');
      expect(enhanced).toContain('class="code-copy"');
      const codeMatch = /<pre tabindex="0"><code(?:\s+class="[^"]+")?>([\s\S]*?)<\/code><\/pre>/.exec(enhanced);
      expect(codeMatch).not.toBeNull();
      expect(textContent(codeMatch![1]!)).toBe(s.code);
    }
  });
});

describe("codeBlock & layout integration", () => {
  test("renders filename + language label, copy button, extra className, and omits noisy pill for plain text", () => {
    const jsBlock = codeBlock(`const x = 1;`, "js", { filename: "example.mjs" });
    expect(jsBlock).toContain('<span class="code-file">example.mjs</span>');
    expect(jsBlock).toContain('<span class="code-lang">JavaScript</span>');
    expect(jsBlock).toContain('class="code-copy"');

    const tsLong = codeBlock(`export type X = string;`, "ts", { filename: "model.d.ts", className: "ts" });
    expect(tsLong).toContain('class="codeblock lang-ts ts"');

    const plain = codeBlock(`plain diagram`, "text");
    expect(plain).toContain("code-plain");
    expect(plain).not.toContain('<span class="code-lang');

    const noCopy = codeBlock(`const a = 1;`, "ts", { copyable: false });
    expect(noCopy).not.toContain("code-copy");
  });

  test("layout.page emits copy script only on pages with code-copy buttons", () => {
    const withCode = page({
      title: "With code",
      description: "desc",
      current: "build",
      root: "../",
      body: codeBlock(`const a = 1;`, "js"),
    });
    expect(withCode).toContain("navigator.clipboard");

    const withoutCode = page({
      title: "No code",
      description: "desc",
      current: "home",
      root: "",
      body: "<p>Hello</p>",
    });
    expect(withoutCode).not.toContain("navigator.clipboard");
  });

  test("zero retired terms in highlight.ts and rendered code chrome", () => {
    const src = readFileSync(join(import.meta.dir, "highlight.ts"), "utf8");
    expect(checkSpecRetiredTerms(src)).toEqual([]);
    const chrome = [
      codeBlock("const x = 1;", "ts", { filename: "example.ts" }),
      codeBlock("{}", "json", { filename: "minimal-teaching.model.json" }),
      codeBlock("curl -o a https://x", "bash", { filename: "Terminal" }),
      codeBlock("pub fn f() {}", "rust"),
      codeBlock("[a]\nb = 1", "toml"),
      codeBlock("0x80 || 0x01", "wire"),
    ]
      .join("\n")
      .replace(/<pre[\s\S]*?<\/pre>/g, "")
      .replace(/<[^>]+>/g, " ");
    expect(retiredTerms(chrome)).toEqual([]);
    expect(checkSpecRetiredTerms(chrome)).toEqual([]);
  });
});
