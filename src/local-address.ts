// A resource:N address binds the literal ID, even when thinning leaves gaps.
// Compare strings to preserve all 64 digits of a FHIR id.
export function localAddressIssue(fullUrl: unknown, id: unknown): string | undefined {
  if (typeof fullUrl !== "string" || !/^resource:/i.test(fullUrl)) return;
  const match = /^resource:(0|[1-9][0-9]{0,63})$/.exec(fullUrl);
  if (!match) return "fullUrl must be resource:N with 1–64 decimal digits and no leading zeros";
  if (id !== match[1]) return `resource.id must be "${match[1]}" to match fullUrl`;
}
