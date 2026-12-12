// Browser and CLI resolve the issuer's explicit choice against the same pinned
// catalog. A private deployment is possible, but earns no shared offline claim.
import { catalog, recommendedPack, release, selectPacks } from "../../src/pack-catalog.ts";
export const BASE = "a0-baseline";
export const packFor = (use: string) => recommendedPack(use) ?? BASE;
export function issuerPack(
  use: string,
  name = packFor(use),
  installed?: { base: string; decoder: string; hash: string | null },
) {
  if (installed && (installed.base !== catalog.base || installed.decoder !== catalog.decoder))
    throw Error("Installed Base or decoder differs from this catalog");
  const base = name === BASE;
  const shared = catalog.packs.find((p) => p.name === name);
  if (!base && !shared && !installed?.hash) throw Error("Unknown Pack " + name);
  const hash = base ? null : (shared?.hash ?? installed!.hash);
  if (installed && hash !== installed.hash) throw Error("Installed Pack differs from this catalog");
  const primary = recommendedPack(use);
  const included = base || selectPacks(primary ? [primary] : []).packs.some((p) => p.name === name);
  return { name, hash, offlineRelease: included ? release : null };
}
