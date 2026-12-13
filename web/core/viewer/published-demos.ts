// Navigation for public examples only. Never pass replacement bytes to the decoder
// under the original envelope. The map contains SHA-256(inner.rawBody) from the
// published 17d9bab examples and the 944c887 catalog, independent of wrappers.
import { hex } from "../../../src/encoding.ts";
import { sha256Sync } from "../../../src/sha256.ts";
import { resolveCardAlias } from "./aliases.ts";
import demos from "./published-demos.json";

export class EarlierDemo extends Error {
  readonly current: boolean;
  constructor(readonly alias: string) {
    super("The card body matches a published lab example. This viewer has not decoded the old card or verified its issuer.");
    this.current = !!resolveCardAlias(alias);
  }
}

export function earlierDemo(body: Uint8Array): EarlierDemo | null {
  const alias = (demos as Record<string, string>)[hex(sha256Sync(body))];
  return alias ? new EarlierDemo(alias) : null;
}
