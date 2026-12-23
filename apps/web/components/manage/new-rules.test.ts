import { ETH, PRODUCTION, ROSE_CHECK } from "@/test/samples.ts";
import { hashPolicy } from "@azara/protocol";
import { expect, test } from "vitest";
import { NO_POLICY } from "@/lib/policy-form/policy.ts";
import type { PolicyEntries } from "@/lib/policy-form/policy.ts";
import { blockedText, readNewRules } from "./new-rules.ts";
import type { LatestEpoch } from "./on-chain.ts";

const DAY = 86_400;
const context = { config: PRODUCTION, asset: ETH, check: ROSE_CHECK };
const entries: PolicyEntries = { ...NO_POLICY, mode: "fixed-split", shares: `0x${"11".repeat(20)}, 1` };
const current = { policyHash: `0x${"00".repeat(32)}`, reviewPeriod: DAY } as const;

test("new rules are read like those of a new distributor", () => {
  const { value, problems, isSame } = readNewRules(entries, context, current);
  expect(value).toMatchObject({ mode: "fixed-split", periodSeconds: "604800" });
  expect([problems, isSame]).toEqual([{}, false]);
  expect(readNewRules(NO_POLICY, context, current)).toEqual({ value: null, problems: { mode: "Choose who gets paid." }, isSame: false });
});

test("a period can't be shorter than the review that was fixed at the start", () => {
  const problem = "The period has to be longer than the review period of this distributor, which is 1 day.";
  expect(readNewRules({ ...entries, periodSeconds: DAY }, context, current)).toEqual({ value: null, problems: { periodSeconds: problem }, isSame: false });
  expect(readNewRules({ ...entries, periodSeconds: DAY }, context, { ...current, reviewPeriod: DAY / 2 }).problems).toEqual({});
});

test("rules that count already are noticed, however they were typed", () => {
  const { value } = readNewRules(entries, context, current);
  if (value === null) throw new Error("these rules are valid");
  const again = { ...entries, minPool: "0.010", shares: `\n0x${"11".repeat(20)};1\n` };
  expect(readNewRules(again, context, { ...current, policyHash: hashPolicy(value) }).isSame).toBe(true);
});

test("an epoch that blocks a change is named, together with what ends that", () => {
  const epoch: LatestEpoch = { id: 5, status: "Review", total: 1n, periodStart: 0, periodEnd: DAY, claimableAt: 2 * DAY };
  expect(blockedText(epoch)).toBe("Epoch 5 can still be stopped. You can change the rules again once its claims are open.");
  // Its claims will never open.
  expect(blockedText({ ...epoch, status: "Stale", claimableAt: null })).toBe("The attester didn't confirm epoch 5 in time. Stop it first, then you can change the rules.");
});
