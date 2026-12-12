import { DEMO_ISSUER_URL, DEMO_JWKS, DEMO_LISTS } from "./data.ts";
import { readDemoBucket } from "../../site/shared/demo-store.ts";

// One decision per verification. Use only evidence already installed with the
// reader or created by Compose. Don't persist an access log of scanned cards.
export function evidenceFetch(
  request: typeof fetch,
  ask: (message: string) => boolean = (message) => window.confirm(message),
): typeof fetch {
  let permission: { base: string; list?: string; approved: boolean } | undefined;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const match =
      /^(https:\/\/.+)\/\.well-known\/(?:jwks|shc2-hashes\/(all|[a-f0-9]{2}|[a-f0-9]{4}))\.json$/.exec(url);
    if (!match) return request(input, init); // Local verifier WASM
    const [, base, list] = match;
    if (base === DEMO_ISSUER_URL) {
      if (!list) return Response.json(DEMO_JWKS);
      const local = list === "all" ? null : readDemoBucket(list, Date.now());
      if (local) return new Response(local, { headers: { "X-SHC2-Demo-Bucket": "localStorage" } });
      const installed = DEMO_LISTS[list];
      if (installed) return new Response(installed);
    }
    if (!permission || permission.base !== base || (list && permission.list !== list)) {
      const disclosure =
        list && list !== "all"
          ? "The request includes hash prefix " + list + ", which may identify this card."
          : "No card hash will be sent. A unique issuer address can still identify the card.";
      const approved = ask(
        "Contact " +
          base +
          " for " +
          (list ? "a signed list and verification key" : "a verification key") +
          "?\n\nThe server can see your IP and the scan time. " +
          disclosure +
          "\n\nCancel to continue without verifying. Opening a Health Link is a separate choice.",
      );
      permission = { base: base!, list, approved };
    }
    if (!permission.approved) throw new Error("Issuer lookup declined. No verification request sent.");
    return request(input, init);
  }) as typeof fetch;
}
