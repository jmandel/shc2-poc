// Alignment checks, evaluated in the page by check-site.ts (section 12). Returns lists of defects:
//   pad     a framed control (button, summary, link styled as a button, option card) whose text comes
//           within 6 px of its left or right border
//   center  a control whose text is not vertically centred within 2 px (summaries excepted: they wrap)
//   edge    a direct child of a content column that does not start at the column's left edge
//           (columns laid out as grids or rows are skipped; mark a deliberate inset with class "inset")
//   rowH    buttons side by side in one group with different heights
// An element inside [data-align-skip] is not checked (the explainer's byte map: cells, not buttons).
(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); if (!r.width || !r.height) return false; for (let a = e; a; a = a.parentElement) { const cs = getComputedStyle(a); if (cs.display === "none" || cs.visibility === "hidden") return false; if (a.hasAttribute("hidden")) return false; } return true; };
  const textRect = (e) => {
    const rects = [];
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const rg = document.createRange(); rg.selectNodeContents(n); for (const r of rg.getClientRects()) if (r.width) rects.push(r); }
    for (const s of e.querySelectorAll("svg, img")) { const r = s.getBoundingClientRect(); if (r.width && vis(s)) rects.push(r); }
    if (!rects.length) return null;
    return { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)), top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)) };
  };
  const name = (e) => `${e.tagName.toLowerCase()}${e.id ? "#" + e.id : ""}${typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).join(".") : ""} "${(e.textContent || "").trim().slice(0, 24)}"`;
  const out = { pad: [], center: [], edge: [], rowH: [] };
  // (a) controls: text inside the padding box with 6 px either side, centred vertically within 2 px
  const controls = [...document.querySelectorAll("button, a.button, summary, label.button, .share .choices label")].filter(vis).filter((e) => !e.closest("svg") && !e.closest("[data-align-skip]"));
  for (const e of controls) {
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e), t = textRect(e);
    if (!t) continue;
    const framed = parseFloat(cs.borderLeftWidth) > 0 || parseFloat(cs.borderTopWidth) > 0 || (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== getComputedStyle(e.parentElement).backgroundColor) || cs.backgroundImage !== "none";
    if (!framed) continue; // text that is not drawn as a box (a heading-like summary, a link) needs no inset
    const bl = parseFloat(cs.borderLeftWidth), br = parseFloat(cs.borderRightWidth), bt = parseFloat(cs.borderTopWidth), bb = parseFloat(cs.borderBottomWidth);
    const inL = t.left - (r.left + bl), inR = (r.right - br) - t.right;
    if (inL < 6 - 0.5 || inR < 6 - 0.5) out.pad.push(`${name(e)} inset ${inL.toFixed(1)}/${inR.toFixed(1)}`);
    const boxMid = (r.top + bt + r.bottom - bb) / 2, txtMid = (t.top + t.bottom) / 2;
    if (Math.abs(boxMid - txtMid) > 2 && e.tagName !== "SUMMARY") out.center.push(`${name(e)} off ${ (txtMid - boxMid).toFixed(1)}`);
  }
  // (b) direct children of content columns share the column's left edge, unless marked .inset
  const cols = [...document.querySelectorAll("main section, main .pagehead, .doc-body, main > .prose, #app > .pagehead, .rec > header.top")].filter(vis);
  for (const c of cols) {
    const cr = c.getBoundingClientRect(), cs = getComputedStyle(c);
    if (cs.display.includes("grid") || (cs.display.includes("flex") && !cs.flexDirection.startsWith("column"))) continue; // children placed in columns on purpose
    const left = cr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
    for (const k of c.children) {
      if (!vis(k) || k.classList.contains("inset") || c.classList.contains("inset")) continue;
      const ks = getComputedStyle(k);
      if (ks.position === "absolute" || ks.position === "fixed" || ks.float !== "none" || ks.display.startsWith("inline") || ks.display === "contents") continue;
      const d = k.getBoundingClientRect().left - left;
      if (Math.abs(d) > 1) out.edge.push(`${name(c)} > ${name(k)} ${d.toFixed(1)}`);
    }
  }
  // (c) buttons in one row of one group have equal heights
  const btns = [...document.querySelectorAll("button, a.button, label.button")].filter(vis);
  const groups = new Map();
  for (const b of btns) { const r = b.getBoundingClientRect(); const key = b.parentElement; const arr = groups.get(key) ?? []; arr.push({ b, r }); groups.set(key, arr); }
  for (const arr of groups.values()) {
    const rows = [];
    for (const x of arr) { const row = rows.find((rw) => Math.abs(rw[0].r.top - x.r.top) <= 2); row ? row.push(x) : rows.push([x]); }
    for (const rw of rows) if (rw.length > 1) { const hs = rw.map((x) => x.r.height); if (Math.max(...hs) - Math.min(...hs) > 1) out.rowH.push(rw.map((x) => `${name(x.b)} ${x.r.height.toFixed(1)}`).join(" | ")); }
  }
  return out;
})()
