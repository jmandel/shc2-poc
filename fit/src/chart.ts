// The frontier as a chart: card bytes (down is smaller) against the cumulative loss of the steps
// taken (right is more lost), with the QR version lines and the target. Each point is a button:
// click it, or move between points with the arrow keys and press Enter. The highest kind of loss
// at a point is shown by the marker's shape, never by colour alone; the planner's choice is
// filled, the point shown below has a ring. Drawn at the container's width, in the page's font.

import { capacity, type PlanResult } from "../../codecs/cycle-year/lift/plan.ts";
import { LOSS_CLASSES } from "../../codecs/cycle-year/lift/steps.ts";

const num = new Intl.NumberFormat("en-US");
const className = (c: number) => (c < 0 ? "nothing yet" : LOSS_CLASSES[c as 0].split(":")[0]);
/** Marker shapes by the highest loss class at a point (classes 0–4, LOSS_CLASSES): none, time of day and display text share the circle; omission a triangle; window a cross. */
function marker(c: number, x: number, y: number, s: number): string {
  const name = c < 0 ? "none" : String(LOSS_CLASSES[c as 0] ?? "").split(":")[0];
  if (name !== "omission" && name !== "window") return `<circle cx="${x}" cy="${y}" r="${s * 0.9}"/>`;
  if (name === "omission") return `<path d="M${x} ${y - s * 1.1}L${x + s * 1.05} ${y + s * 0.8}L${x - s * 1.05} ${y + s * 0.8}Z"/>`;
  return `<path d="M${x - s} ${y - s}L${x + s} ${y + s}M${x + s} ${y - s}L${x - s} ${y + s}" class="cross"/>`;
}
const classOf = (name: string) => Number(Object.entries(LOSS_CLASSES).find(([, n]) => String(n).split(":")[0] === name)?.[0] ?? -1);
export const LEGEND = [[0, "nothing, time of day or display text"], [classOf("omission"), "omission"], [classOf("window"), "window"]] as const;

export function frontierChart(r: PlanResult, selected: number, planned: number, qrLabel: (bytes: number) => string, width = 0, lastStep: (i: number) => string = () => ""): string {
  const host = document.getElementById("plan-body");
  const W = Math.max(280, Math.round(width || host?.clientWidth || 640));
  const fs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const H = Math.round(Math.min(Math.max(W * 0.62, 15 * fs), 26 * fs));
  const m = { l: fs * 3.4, r: fs * 2.6, t: fs * 1.8, b: fs * 2.6 };
  const pts = r.frontier;
  const maxLoss = Math.max(1, ...pts.map((p) => p.loss));
  const maxBytes = Math.max(pts[0].bytes, r.target) * 1.06;
  const X = (v: number) => m.l + (v / maxLoss) * (W - m.l - m.r);
  const Y = (b: number) => m.t + (1 - b / maxBytes) * (H - m.t - m.b);
  const parts: string[] = [];
  // QR version lines, thinned so their labels do not collide
  let lastY = -1e9;
  for (let v = 40; v >= 1; v--) {
    const cap = capacity(v, r.qr.level, r.qr.form);
    if (cap > maxBytes || cap < 0.04 * maxBytes) continue;
    const y = Y(cap);
    if (y - lastY < fs * 1.3) continue;
    lastY = y;
    parts.push(`<line class="vline" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/><text class="vlabel" x="${W - m.r + 4}" y="${y + fs * 0.3}">${v}</text>`);
  }
  // axes
  const yTicks = niceTicks(maxBytes, 4);
  for (const t of yTicks) parts.push(`<text class="tick" x="${m.l - 6}" y="${Y(t) + fs * 0.3}" text-anchor="end">${num.format(t)}</text>`);
  for (const t of niceTicks(maxLoss, 3)) parts.push(`<text class="tick" x="${X(t)}" y="${H - m.b + fs * 1.15}" text-anchor="middle">${num.format(t)}</text>`);
  parts.push(`<line class="axis" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${H - m.b}"/><line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>`);
  parts.push(`<text class="axlabel" x="${m.l}" y="${H - fs * 0.25}">loss units, added up →</text>`);
  parts.push(`<text class="axlabel" x="${m.l - 6}" y="${fs * 0.9}" text-anchor="start">card bytes</text>`);
  parts.push(`<text class="axlabel" x="${W - 2}" y="${fs * 0.9}" text-anchor="end">QR version</text>`);
  // the target
  const ty = Y(r.target);
  parts.push(`<line class="target" x1="${m.l}" x2="${W - m.r}" y1="${ty}" y2="${ty}"/>${W >= 30 * fs ? `<text class="tlabel" x="${W - m.r - 4}" y="${ty - fs * 0.35}" text-anchor="end">target ${num.format(r.target)}</text>` : ""}`);
  // the path and the points: only points smaller than every point before them are on the frontier; a point
  // that a step made larger (it pays off only with a later step) is not drawn as one
  let smallest = Infinity;
  const onFrontier = pts.map((p) => (p.bytes < smallest || p === pts[0] ? ((smallest = Math.min(smallest, p.bytes)), true) : false));
  parts.push(`<polyline class="path" points="${pts.filter((_, i) => onFrontier[i]).map((p) => `${X(p.loss)},${Y(p.bytes)}`).join(" ")}"/>`);
  const s = Math.max(4.5, fs * 0.36);
  pts.forEach((p, i) => {
    if (!onFrontier[i]) return;
    const x = X(p.loss), y = Y(p.bytes);
    const label = `Point ${i}: ${num.format(p.bytes)} bytes, ${qrLabel(p.bytes)}; ${p.steps.length} step${p.steps.length === 1 ? "" : "s"}, the most severe ${className(p.maxClass)}${lastStep(i) ? `; last step: ${lastStep(i)}` : ""}${i === planned ? "; the planner's choice" : ""}`.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    parts.push(`<g class="pt${i === planned ? " planned" : ""}${i === selected ? " sel" : ""}" data-point="${i}" tabindex="${i === selected ? 0 : -1}" role="button" aria-pressed="${i === selected}" aria-label="${label}"><title>${label}</title>
${i === selected ? `<circle class="ring" cx="${x}" cy="${y}" r="${s * 2}"/>` : ""}<circle class="hit" cx="${x}" cy="${y}" r="${Math.max(s * 2.2, 12)}"/>${marker(p.maxClass, x, y, s)}</g>`);
  });
  const legend = LEGEND.map(([c, t]) => `<li><svg viewBox="-8 -8 16 16" width="14" height="14" aria-hidden="true" class="lg">${marker(c, 0, 0, 5)}</svg> ${t}</li>`).join("");
  return `<div class="chartwrap"><svg class="frontier" id="frontier" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="The frontier: ${pts.length} points from ${num.format(pts[0].bytes)} bytes down to ${num.format(pts[pts.length - 1].bytes)} bytes">${parts.join("")}</svg></div>
<ul class="legend inline"><li><b>Shape: the most severe step so far</b></li>${legend}</ul>
<ul class="legend inline"><li><svg viewBox="-8 -8 16 16" width="14" height="14" aria-hidden="true" class="lg planned">${marker(classOf("omission"), 0, 0, 5)}</svg> filled: the planner's choice</li><li><svg viewBox="-12 -12 24 24" width="18" height="18" aria-hidden="true" class="lg"><circle class="ring" r="9"/>${marker(classOf("omission"), 0, 0, 4)}</svg> ringed: the card shown below</li><li><svg viewBox="0 0 24 10" width="24" height="10" aria-hidden="true"><line class="target" x1="0" x2="24" y1="5" y2="5"/></svg> the target, ${num.format(r.target)} bytes</li></ul>`;
}

function niceTicks(max: number, n: number): number[] {
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(Math.round(v));
  return out;
}

/** Click and keyboard: arrows move the focus between points, Enter or Space selects. */
export function bindChart(scope: ParentNode, onSelect: (i: number) => void): void {
  const svg = scope.querySelector<SVGSVGElement>("#frontier");
  if (!svg) return;
  const points = () => [...svg.querySelectorAll<SVGGElement>(".pt")];
  svg.addEventListener("click", (e) => {
    const g = (e.target as Element).closest<SVGGElement>(".pt");
    if (g) onSelect(Number(g.dataset.point));
  });
  svg.addEventListener("keydown", (e) => {
    const g = (e.target as Element).closest<SVGGElement>(".pt");
    if (!g) return;
    const all = points(), i = all.indexOf(g);
    let j = i;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") j = Math.min(all.length - 1, i + 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") j = Math.max(0, i - 1);
    else if (e.key === "Home") j = 0;
    else if (e.key === "End") j = all.length - 1;
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(i); return; }
    else return;
    e.preventDefault();
    all[i].setAttribute("tabindex", "-1");
    all[j].setAttribute("tabindex", "0");
    all[j].focus();
  });
}
