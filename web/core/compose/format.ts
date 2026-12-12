import type { ComposedOutput, ComposerState } from "./state.ts";

export const countFmt = new Intl.NumberFormat("en-US");

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${countFmt.format(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function fmtHexByte(b: number): string {
  return `0x${b.toString(16).padStart(2, "0")}`;
}

export function fmtQrVer(v: number | null): string {
  return v !== null ? `Version ${v}-L` : ">Version 40";
}

export interface SigningBadgeView {
  className: string;
  text: string;
}

export function deriveSigningBadge(state: ComposerState, out: ComposedOutput): SigningBadgeView {
  const hasBoundLink = out.linkedRecord?.mode === "bound-local";
  if (state.codecBusy) {
    return { className: "sign-badge is-busy", text: state.codecBusy };
  }
  if (state.signingBusy) {
    return {
      className: "sign-badge is-busy",
      text:
        state.authType === "signed-es384" && !hasBoundLink
          ? "Signing with ES384…"
          : "Signing with ML-DSA-65…",
    };
  }
  if (state.authType === "hash-listed") {
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    return {
      className: state.hashListRevoked ? "sign-badge is-revoked" : "sign-badge is-signed",
      text: state.hashListRevoked
        ? `Revoked · Hash list${msPart}`
        : hasBoundLink
          ? `Signed · Hash list + link${msPart}`
          : `Signed · Hash list${msPart}`,
    };
  }
  if (state.authType === "signed-es384") {
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    return {
      className: "sign-badge is-signed",
      text: hasBoundLink ? `Signed · ES384 + link${msPart}` : `Signed · ES384${msPart}`,
    };
  }
  if (state.authType === "signed") {
    const msPart = out.signMs !== null ? ` (${out.signMs} ms)` : "";
    return {
      className: "sign-badge is-signed",
      text: hasBoundLink ? `Signed · ML-DSA-65 + link${msPart}` : `Signed · ML-DSA-65${msPart}`,
    };
  }
  if (hasBoundLink) {
    const msPart = out.linkedRecord?.signMs != null ? ` (${out.linkedRecord.signMs} ms)` : "";
    return { className: "sign-badge is-signed", text: `Unsigned · Link signed${msPart}` };
  }
  return { className: "sign-badge", text: "Unsigned" };
}

export interface BreakdownSegment {
  key: string;
  cls: string;
  label: string;
  bytes: number;
  pct: number;
}

export function deriveBreakdownSegments(out: ComposedOutput): BreakdownSegment[] {
  const total = Math.max(1, out.cardBytes.length);
  return [
    { key: "auth", cls: "seg-auth", label: "Signature / Trust", bytes: out.authBytes },
    { key: "codec", cls: "seg-codec", label: "Codec Ref", bytes: out.codecRefBytes },
    { key: "header", cls: "seg-shlink", label: "SH2 header", bytes: out.merkle?.headerBytes ?? 0 },
    { key: "payload", cls: "seg-payload", label: "Compressed content", bytes: out.payloadBytes - (out.merkle?.headerBytes ?? 0) },
    { key: "check", cls: "seg-check", label: "2 B Check", bytes: out.checkBytes },
  ]
    .filter((s) => s.bytes > 0)
    .map((s) => ({ ...s, pct: Math.max(0.5, (s.bytes / total) * 100) }));
}
