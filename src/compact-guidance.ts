// Authoring hints on the supplied Bundle, independent of shape and wire validity.
// These thresholds only suppress noise. They never change or reject a record.
export function compactGuidance(bundle: unknown): {id: string; message: string}[] {
  if (!bundle || typeof bundle !== "object") return [];
  const { entry, type, signature } = bundle as Record<string, unknown>;
  if (!Array.isArray(entry)) return [];
  const hints = [];
  let wide = 0, maxCodes = 0, narrative = 0;
  const encoder = new TextEncoder();
  const stack: unknown[] = [bundle];
  while (stack.length) {
    const value = stack.pop();
    if (!value || typeof value !== "object") continue;
    const {coding, text} = value as Record<string, any>;
    if (Array.isArray(coding) && coding.length >= 5) {
      wide++;
      maxCodes = Math.max(maxCodes, coding.length);
    }
    if (typeof text?.div === "string" && typeof text.status === "string")
      narrative += encoder.encode(text.div).length;
    for (const item of Object.values(value)) stack.push(item);
  }
  if (wide) hints.push({id: "coding", message:
    `${wide} concept${wide === 1 ? " has" : "s have"} five or more codings (up to ${maxCodes}). When mapping a new card, include required and meaningful codings. Avoid exporting every terminology translation.`});
  if (narrative >= 1024) hints.push({id: "narrative", message:
    `Narratives contain ${narrative} UTF-8 bytes before compression. Consider a separately authored structured summary and link the full document. Preserve required and clinically unique text.`});
  if (type === "collection" && !signature) {
    const dates = entry.map(e => e?.resource?.effectiveDateTime ?? e?.resource?.effectivePeriod?.start)
      .filter(d => typeof d === "string" && /^\d{4}-\d\d-\d\d/.test(d))
      .map(d => d.slice(0,10));
    let up = 0, down = 0;
    for (let i = 1; i < dates.length; i++) {
      if (dates[i] > dates[i-1]) up++;
      if (dates[i] < dates[i-1]) down++;
    }
    if (up + down >= 20 && Math.min(up, down) * 4 >= up + down)
      hints.push({id: "ordering", message:
        "Observation dates frequently change direction. When order is incidental, use a stable date order or the card’s ordering recipe before assigning references."});
  }
  return hints;
}
