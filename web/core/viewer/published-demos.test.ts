import { expect, test } from "bun:test";
import { parseEnvelope, pack } from "../../../src/card.ts";
import { cardBytesFromText } from "../../../src/transport.ts";
import { resolveCardAlias } from "./aliases.ts";
import { earlierDemo, EarlierDemo } from "./published-demos.ts";
import { loadFromBytes, loadFromText } from "./load.ts";
import demos from "./published-demos.json";

// Published links from 17d9bab and 944c887. Exercise both share and QR transports.
const examples: [string, string, boolean][] = [
  [
    "https://lab.smarthealth.cards/#shc2:/b/AINPY9ejHW4taq7Ht7yxRvmEXzQr_EcjjP9BatbAtcDCAFCpsfvSaNHMF3hrWkxrEM0NiAmM8fF4xTUw0F_xchc5tg",
    "cycle-log/minimal",
    true
  ],
  [
    "https://lab.smarthealth.cards/#shc2:/b/gAACBAAVbGFiLnNtYXJ0aGVhbHRoLmNhcmRzulmoUcODNTkAYFXJZR21wCihrZYh21vG9Mh8kwSWHumxJQc1lkbYYKJSKcvyNh3PM6gQorty_Dbc7IRIvKaL-_ZzEOX9pmgLkCbhisxBmGKnR4lGkVZDS4rZlwTyE2YdwZRK2UjgsfjpCADeVgISw2DKFsKs4hje5McLvXXut9ZnqGsLUdgh8LlGUAlvAACLsjqV1cYRyxfDD8tturigQMoZUPxgtTyk1UNKKYAO8e4TWlmn5dHVTArNTL7bppsNu-BnXl1TggGbMQZ9z21n8l2S03Y8f5vYmGsbfYArMg",
    "pgx-cpic/high-risk-multi",
    false
  ],
  [
    "https://lab.smarthealth.cards/#shc2:/b/gAACBAAVbGFiLnNtYXJ0aGVhbHRoLmNhcmRzulmoUcODNTkAYPG6aIQzq9vpK-bLbCwyyAU3FGWLoELAhA4F9dmvVKc6GRjSAU84Apj1goHWw4xCWvj5dbzWWx5aAUtU4kxK0prG_I2vkWvtYJHnH--O_tNXQIAFap4w8HDu6RGbETCgFwIJzAMAAI7iFsnD1xzEGk3KR1ZmZyE9P7TE0fgWmrJFvHWAsufNgX4RLb02nQFplpANLogznI3xdU6QWiLk4YB4NPerpKkEahUPgQaxEgLD1v1jPbytuyp051lbl8f6_wY-HWNbuNCxjS-qgEaVgECTlRwbOpJ8G8chVtZWed6UjvA44hcei0Dul5_CNXDbzUjhZQ8_ST77vP788_2zWmrRnIj6_uFigjwYWbgkcEkxIkFIKcdtCrCZ8UaakL2iT4TphfwOtnTl0zsO40FBadr7qt04uWu9dxeaMKkjkSPkZuFDLCzDBJJBOwCsTw",
    "fhir-generic/immunization-4doses",
    true
  ],
  [
    "https://lab.smarthealth.cards/#shc2:/b/gAABFWxhYi5zbWFydGhlYWx0aC5jYXJkc8sxhgAg7w8ySziHTAPaibwCgPxFsYWIuc21hcnRoZWFsdGguY2FyZHMvZGVtby1zaGwvaXBzLWVkLXRyYXVtYS5qd2UXFY8DI-7bZXZqVs5jFV0iwxmXnx4PiN9bnc48EBNZbvAevdKg-FV-Dozq2NhAiohAqOTC6trCQKjkwtzmzMrkQKbq2trC5PJAVkCYwsTmBmC",
    "fhir-generic/shlink-only",
    true
  ],
  [
    "https://lab.smarthealth.cards/#shc2:/0065451951125100064597514642928307473777669393659371270621885660421653712757814966166326902209986437763389587652790250334991589595532694619834787193633332649477681105231233212937508359563465875339083292022557731697480557000053190",
    "cycle-log/minimal",
    true
  ]
];

test("earlier examples offer a separate destination without a lookup or trust transfer", async () => {
  let requests = 0;
  for (const [url, alias, current] of examples) {
    const result = await loadFromText(url, {
      fetchFn: Object.assign(async () => { requests++; throw new Error("Unexpected network request"); }, { preconnect: fetch.preconnect }),
    }).catch(e => e);
    expect(result).toBeInstanceOf(EarlierDemo);
    expect(result).toMatchObject({ alias, current });
    expect(result.auth).toBeUndefined();
  }
  expect(requests).toBe(0);
});

test("a damaged card or a different body never gets a demo handoff", async () => {
  const bytes = cardBytesFromText(examples[0][0].split("#")[1]);
  const { inner } = parseEnvelope(bytes);
  bytes[bytes.length-1] ^= 1;
  await expect(loadFromBytes(bytes)).rejects.toThrow();
  expect(await loadFromBytes(bytes).catch(e => e)).not.toBeInstanceOf(EarlierDemo);
  inner.input[0] ^= 1;
  expect(earlierDemo(parseEnvelope(pack(inner)).inner.rawBody)).toBeNull();
});

test("the historical table has exact digests, safe paths and no redirects back to itself", () => {
  expect(Object.keys(demos)).toHaveLength(186);
  let current = 0;
  for (const [digest, alias] of Object.entries(demos)) {
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(alias).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/);
    const target = resolveCardAlias(alias);
    if (target) {
      current++;
      expect(earlierDemo(parseEnvelope(target.cardBytes).inner.rawBody)).toBeNull();
    }
  }
  expect(current).toBe(140);
});
