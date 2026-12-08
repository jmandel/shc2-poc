/**
 * web/core/viewer/fhir-helpers.ts — Pure FHIR R4/R5 extraction, reference resolution,
 * date/age formatting, quantity formatting, and URL/media allowlisting helpers.
 *
 * 100% pure TypeScript — zero HTML strings, zero React, zero DOM, zero Node APIs.
 */

export interface FhirCoding {
  system: string;
  code: string;
  display: string;
}

export const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export const intFmt = new Intl.NumberFormat("en-US");

export function fmtInt(n: number): string {
  return intFmt.format(n);
}

export function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function capFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : "";
}

export function slugifyId(s: string, fallback = "record"): string {
  const slug = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || fallback;
}

export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function fmtBytesShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} KB`;
  return `${fmtInt(n)} B`;
}

export function bundleResources(bundle: any, type?: string): any[] {
  if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.entry)) return [];
  const out: any[] = [];
  for (const e of bundle.entry) {
    const r = e?.resource;
    if (r && typeof r === "object" && (!type || r.resourceType === type)) {
      out.push(r);
    }
  }
  return out;
}

export function indexBundle(bundle: any): Map<string, any> {
  const idx = new Map<string, any>();
  if (!bundle || !Array.isArray(bundle.entry)) return idx;
  for (const e of bundle.entry) {
    const r = e?.resource;
    if (!r || typeof r !== "object") continue;
    if (typeof e.fullUrl === "string" && e.fullUrl) idx.set(e.fullUrl, r);
    if (r.resourceType && r.id != null) {
      idx.set(`${r.resourceType}/${r.id}`, r);
      idx.set(`resource:${r.id}`, r);
    }
  }
  return idx;
}

export function resolveRef(
  index: Map<string, any>,
  ref?: string | { reference?: string } | null,
  container?: any,
): any | null {
  const refStr =
    typeof ref === "string" ? ref : typeof ref?.reference === "string" ? ref.reference : "";
  if (!refStr) return null;
  if (refStr.startsWith("#")) {
    const cid = refStr.slice(1);
    const contained = Array.isArray(container?.contained) ? container.contained : [];
    return contained.find((c: any) => c && String(c.id ?? "") === cid) ?? null;
  }
  const direct = index.get(refStr);
  if (direct) return direct;
  const tail = refStr.replace(/^https?:\/\/[^/]+\/(?:[^/]+\/)*?([A-Z][A-Za-z]+\/[^/?#]+)$/, "$1");
  return tail !== refStr ? index.get(tail) ?? null : null;
}

export function codingsOf(cc: any): FhirCoding[] {
  if (!cc || typeof cc !== "object" || !Array.isArray(cc.coding)) return [];
  const out: FhirCoding[] = [];
  for (const c of cc.coding) {
    if (c && typeof c === "object") {
      out.push({
        system: typeof c.system === "string" ? c.system : "",
        code: typeof c.code === "string" ? c.code : "",
        display: typeof c.display === "string" ? c.display : "",
      });
    }
  }
  return out;
}

export function profilesOf(res: any): string[] {
  return Array.isArray(res?.meta?.profile)
    ? res.meta.profile.filter((p: unknown): p is string => typeof p === "string")
    : [];
}

export function hasCode(cc: any, code: string, systemSubstr?: string): boolean {
  return codingsOf(cc).some(
    (c) => c.code === code && (!systemSubstr || c.system.includes(systemSubstr)),
  );
}

export function ccLabel(cc: any, fallback = ""): string {
  if (!cc) return fallback;
  if (typeof cc === "string") return cc || fallback;
  if (typeof cc.text === "string" && cc.text) return cc.text;
  for (const c of codingsOf(cc)) {
    if (c.display) return c.display;
    if (c.code) return c.code;
  }
  return fallback;
}

export function isCodecDerived(res: any): boolean {
  const tags = res?.meta?.tag;
  if (!Array.isArray(tags)) return false;
  return tags.some(
    (t: any) =>
      t?.code === "codec-derived" &&
      (!t?.system ||
        String(t.system).includes("shc2-provenance") ||
        String(t.system).includes("smarthealth.cards")),
  );
}

export function findExtension(obj: any, urlOrSuffix: string): any | undefined {
  const exts = obj?.extension;
  if (!Array.isArray(exts)) return undefined;
  return exts.find(
    (e: any) => typeof e?.url === "string" && (e.url === urlOrSuffix || e.url.endsWith(urlOrSuffix)),
  );
}

export function extractNotes(res: any): string[] {
  if (!Array.isArray(res?.note)) return [];
  const out: string[] = [];
  for (const n of res.note) {
    const t = typeof n?.text === "string" ? n.text.trim() : "";
    if (t) out.push(t);
  }
  return out;
}

export function joinNotes(res: any, sep = " · "): string {
  return extractNotes(res).join(sep);
}

export function formatPersonName(res: any, fallback = ""): string {
  if (!res) return fallback;
  if (typeof res === "string") return res.trim() || fallback;
  const rawName = res.name ?? res;
  if (typeof rawName === "string") return rawName.trim() || fallback;
  const n = Array.isArray(rawName) ? rawName[0] : rawName;
  if (!n || typeof n !== "object") return fallback;
  if (typeof n.text === "string" && n.text.trim()) return n.text.trim();
  const prefix = Array.isArray(n.prefix) ? n.prefix.filter(Boolean).join(" ") : "";
  const given = Array.isArray(n.given) ? n.given.filter(Boolean).join(" ") : "";
  const family = typeof n.family === "string" ? n.family : "";
  const suffix = Array.isArray(n.suffix) ? n.suffix.filter(Boolean).join(" ") : "";
  const full = [prefix, given, family].filter(Boolean).join(" ");
  return (suffix ? `${full}${full ? ", " : ""}${suffix}` : full).trim() || fallback;
}

export function extractPhone(res: any): string {
  if (!Array.isArray(res?.telecom)) return "";
  const tel = res.telecom.find(
    (t: any) => t?.system === "phone" && typeof t?.value === "string" && t.value.trim(),
  );
  return tel ? tel.value.trim() : "";
}

export function extractNpi(res: any): string {
  if (!Array.isArray(res?.identifier)) return "";
  const npi = res.identifier.find(
    (id: any) =>
      typeof id?.value === "string" &&
      id.value.trim() &&
      (String(id?.system ?? "").includes("us-npi") ||
        String(id?.type?.text ?? "").toUpperCase() === "NPI"),
  );
  return npi ? npi.value.trim() : "";
}

export function safeTelHref(phone?: string): string {
  if (!phone) return "";
  const cleaned = String(phone).replace(/[^0-9+(),;*#.-]/g, "");
  const digitCount = (cleaned.match(/\d/g) ?? []).length;
  return digitCount >= 3 ? `tel:${cleaned}` : "";
}

export function safeHttpUrl(raw?: string, opts: { httpsOnly?: boolean } = {}): string {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    if (opts.httpsOnly ? u.protocol !== "https:" : u.protocol !== "https:" && u.protocol !== "http:") {
      return "";
    }
    if (u.username || u.password) return "";
    return u.href;
  } catch {
    return "";
  }
}

export function extractPatientPhotoDataUri(pat: any): string {
  const p0 = Array.isArray(pat?.photo) ? pat.photo[0] : null;
  if (!p0 || typeof p0.data !== "string" || typeof p0.contentType !== "string") return "";
  const ct = p0.contentType.toLowerCase().trim();
  const b64 = p0.data.replace(/\s+/g, "");
  if (
    (ct === "image/jpeg" || ct === "image/png" || ct === "image/webp") &&
    b64.length > 0 &&
    b64.length <= 500_000 &&
    /^[A-Za-z0-9+/=]+$/.test(b64)
  ) {
    return `data:${ct};base64,${b64}`;
  }
  return "";
}

export function fmtDate(iso?: string, fallback = ""): string {
  if (iso == null) return fallback;
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso;
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}, ${iso.slice(0, 4)}`;
}

export function fmtShortDate(iso?: string, fallback = ""): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso ?? fallback;
  const m = MONTHS[Number(iso.slice(5, 7)) - 1] ?? iso.slice(5, 7);
  return `${m} ${Number(iso.slice(8, 10))}`;
}

export function fmtDateTime(iso?: string, fallback = ""): string {
  if (!iso) return fallback;
  const base = fmtDate(iso, fallback);
  const tm = /T(\d{2}:\d{2})/.exec(iso);
  return tm ? `${base} ${tm[1]}` : base;
}

export function fmtDateRange(startIso?: string, endIso?: string): string {
  if (!startIso && !endIso) return "";
  if (startIso && !endIso) return fmtDate(startIso);
  if (!startIso && endIso) return fmtDate(endIso);
  const s = startIso!.slice(0, 10);
  const e = endIso!.slice(0, 10);
  if (s === e) return fmtDate(s);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(e) && s.slice(0, 4) === e.slice(0, 4)) {
    return `${fmtShortDate(s)} – ${fmtDate(e)}`;
  }
  return `${fmtDate(s)} – ${fmtDate(e)}`;
}

export function fmtPeriod(period?: { start?: string; end?: string } | null, fallback = ""): string {
  if (!period) return fallback;
  if (period.start && period.end) return fmtDateRange(period.start, period.end);
  if (period.start) return `since ${fmtDate(period.start)}`;
  if (period.end) return `until ${fmtDate(period.end)}`;
  return fallback;
}

export function computeAge(birthDate?: string, refDate?: string): number | null {
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}/.test(birthDate)) return null;
  const by = Number(birthDate.slice(0, 4));
  const bm = Number(birthDate.slice(5, 7));
  const bd = Number(birthDate.slice(8, 10));
  let ry: number;
  let rm: number;
  let rd: number;
  if (refDate && /^\d{4}-\d{2}-\d{2}/.test(refDate)) {
    ry = Number(refDate.slice(0, 4));
    rm = Number(refDate.slice(5, 7));
    rd = Number(refDate.slice(8, 10));
  } else {
    const now = new Date();
    ry = now.getUTCFullYear();
    rm = now.getUTCMonth() + 1;
    rd = now.getUTCDate();
  }
  let age = ry - by;
  if (rm < bm || (rm === bm && rd < bd)) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
}

export function formatQuantity(q: any): string {
  if (!q || typeof q !== "object") return "";
  const comp = typeof q.comparator === "string" ? q.comparator : "";
  const val = q.value != null ? String(q.value) : "";
  const unit =
    typeof q.unit === "string" && q.unit ? q.unit : typeof q.code === "string" ? q.code : "";
  return `${comp}${val}${val && unit ? " " : ""}${unit}`.trim();
}

export function formatObsValue(obs: any): string {
  if (!obs || typeof obs !== "object") return "";
  if (obs.valueQuantity) return formatQuantity(obs.valueQuantity);
  if (obs.valueCodeableConcept) return ccLabel(obs.valueCodeableConcept);
  if (typeof obs.valueBoolean === "boolean") return obs.valueBoolean ? "Yes" : "No";
  if (typeof obs.valueString === "string" && obs.valueString) return obs.valueString;
  if (typeof obs.valueInteger === "number") return String(obs.valueInteger);
  if (typeof obs.valueDateTime === "string" && obs.valueDateTime) return fmtDateTime(obs.valueDateTime);
  if (obs.valueRange) {
    const lo = formatQuantity(obs.valueRange.low);
    const hi = formatQuantity(obs.valueRange.high);
    if (lo || hi) return `${lo || "—"} – ${hi || "—"}`;
  }
  if (obs.valueSampledData) {
    const sd = obs.valueSampledData;
    const pts = typeof sd.data === "string" ? sd.data.trim().split(/\s+/).filter(Boolean).length : 0;
    const period = isFiniteNum(sd.period) ? `${Math.round(1000 / sd.period)} Hz` : "";
    return ["Sampled waveform", pts ? `${fmtInt(pts)} samples` : "", period]
      .filter(Boolean)
      .join(" · ");
  }
  if (Array.isArray(obs.component) && obs.component.length) {
    return obs.component
      .map((c: any) => {
        const lbl = ccLabel(c?.code);
        const val = formatObsValue(c);
        return lbl && val ? `${lbl}: ${val}` : val || lbl;
      })
      .filter(Boolean)
      .join("; ");
  }
  if (obs.dataAbsentReason) return ccLabel(obs.dataAbsentReason);
  return "";
}

export function findComponentQuantity(
  obs: any,
  codes: string | readonly string[],
): { value: number; unit: string; code: string } | null {
  if (!Array.isArray(obs?.component)) return null;
  const set = typeof codes === "string" ? [codes] : codes;
  for (const c of obs.component) {
    if (set.some((code) => hasCode(c?.code, code)) && isFiniteNum(c?.valueQuantity?.value)) {
      return {
        value: c.valueQuantity.value,
        unit: String(c.valueQuantity.unit ?? c.valueQuantity.code ?? ""),
        code: String(c.valueQuantity.code ?? c.valueQuantity.unit ?? ""),
      };
    }
  }
  return null;
}

export function findComponentConcept(obs: any, codes: string | readonly string[]): string {
  if (!Array.isArray(obs?.component)) return "";
  const set = typeof codes === "string" ? [codes] : codes;
  for (const c of obs.component) {
    if (set.some((code) => hasCode(c?.code, code))) {
      return (
        ccLabel(c?.valueCodeableConcept) ||
        (typeof c?.valueString === "string" ? c.valueString : "")
      );
    }
  }
  return "";
}
