import "@/test/settings.ts";
import type { DistributorResponse } from "@azara/protocol/api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ETH, PRODUCTION } from "@/test/samples.ts";
import { PendingChanges } from "./pending-changes.tsx";

const [PUBLISHER, ATTESTER] = [`0x${"b1".repeat(20)}`, `0x${"b2".repeat(20)}`] as const;
const HASH = `0x${"9".repeat(64)}` as const;
const SERVED = { publisher: true, attester: true };

function render(changes: Partial<DistributorResponse>, rulesSince: number | null = null): string {
  // Only what the notices read. Everything else of a distributor doesn't matter here.
  const distributor = {
    address: ETH.address, asset: ETH, policy: null, recipients: { kind: "unknown" }, operators: { ...PRODUCTION.operators, azara: true, retired: false },
    pendingOperators: null, pendingPolicy: null, pendingOwner: null, ...changes,
  } as unknown as DistributorResponse;
  return renderToStaticMarkup(createElement(PendingChanges, { distributor, served: SERVED, servedLater: null, rulesSince, now: 1_000 }));
}
const textOf = (html: string) => html.replaceAll(/<[^>]*>/g, "");

test("names new operators in a sentence without signs, and each of them once more with its role", () => {
  const html = render({ pendingOperators: { publisher: PUBLISHER, attester: ATTESTER, effectiveAt: 2_000 } });
  const [sentence = ""] = /<p[^>]*>After that, .*?<\/p>/.exec(html) ?? [];
  expect(textOf(sentence)).toBe("After that, 0xb1B1\u2026B1b1 and 0xB2b2\u2026b2B2 decide future payouts.");
  expect(sentence).not.toMatch(/<button|<a /);
  const roles = [...html.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd>(.*?)<\/dd>/g)];
  expect(roles.map(([, role]) => role)).toEqual(["New publisher", "New attester"]);
  for (const [, , chip = ""] of roles) expect(chip).toContain("<button");
});

test("leaves rules that nobody has published to the section about the rules, once they count", () => {
  const change = { pendingPolicy: { policyHash: HASH, effectiveAt: 500, policy: null, recipients: { kind: "unknown" } } } as const;
  expect(textOf(render(change))).toContain(`Nobody has published them yet. Only their hash is known: ${HASH}`);
  expect(textOf(render(change, 600))).not.toContain("published");
});
