import { expect, test } from "bun:test";
import { clinicalReader } from "./clinical.ts";
import { profiles, type Bundle } from "./card-shape.ts";
import bp from "../cards/bp-smbp.json";
import ips from "../cards/ips-full.json";
import sample from "../codecs/bp-smbp/examples/minimal-7d.json";
const check = clinicalReader([ips, bp]);
const { strict, open } = profiles(bp);

test("A link alone has no inline clinical assertion to evaluate", () => {
  expect(check({ shlink: { url: "https://example.org" } })).toEqual({ kind: "link" });
  expect(() => check({})).toThrow();
});

test("A profile hint is optional, never sufficient and never initiates a lookup", () => {
  const bundle = structuredClone(sample.bundle) as Bundle;
  bundle.meta.profile = [];
  const first = check({ bundle });
  if (first.kind === "link") throw Error();
  expect(first.checks.find((r) => r.id === bp.id)?.assessment?.match).toBe("strict");
  const unknown = open.url + "|future";
  bundle.meta.profile = [strict.url + "|" + bp.version, open.url, unknown];
  Object.assign(bundle.entry[0].resource, {
    extension: [{ url: "https://example.org/local", valueString: "x" }],
  });
  const extra = check({ bundle, shlink: {} });
  if (extra.kind !== "hybrid") throw Error();
  expect(extra.checks[0].assessment?.match).toBe("open");
  expect(extra.checks[0].failed).toEqual(["strict"]);
  expect(extra.unchecked).toEqual([unknown]);
  bundle.entry.shift();
  const invalid = check({ bundle });
  if (invalid.kind === "link") throw Error();
  expect(invalid.checks[0].failed).toEqual(["strict", "open"]);
});
