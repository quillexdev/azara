// What `Schedule new rules` asks for beyond the rules of the wizard.
import { hashPolicy } from "@azara/protocol";
import type { DistributorResponse } from "@azara/protocol/api";
import { durationText } from "@/lib/format.ts";
import { readPolicy } from "@/lib/policy-form/policy.ts";
import type { PolicyContext, PolicyEntries } from "@/lib/policy-form/policy.ts";
import type { RevertTexts } from "@/lib/transaction.ts";
import type { LatestEpoch } from "./on-chain.ts";

type Current = Pick<DistributorResponse, "policyHash" | "reviewPeriod">;

/** `isSame` is true when these are the rules that count already. */
export function readNewRules(entries: PolicyEntries, context: PolicyContext, { policyHash, reviewPeriod }: Current) {
  const { value, problems } = readPolicy(entries, context);
  // The review period was fixed when the distributor was created, so only the period can give way.
  if (value !== null && Number(value.periodSeconds) <= reviewPeriod) {
    const problem = `The period has to be longer than the review period of this distributor, which is ${durationText(reviewPeriod)}.`;
    return { value: null, problems: { periodSeconds: problem }, isSame: false };
  }
  return { value, problems, isSame: value !== null && hashPolicy(value) === policyHash };
}

/**
 * Why the contract lets nobody change the rules once the scheduled ones count from the end of this epoch
 * on: whoever stops the epoch would move that moment.
 */
export function blockedText({ id, status }: LatestEpoch): string {
  return status === "Stale"
    ? `The attester didn't confirm epoch ${id} in time. Stop it first, then you can change the rules.`
    : `Epoch ${id} can still be stopped. You can change the rules again once its claims are open.`;
}

/** The same reasons, in case something has happened since the page last looked. */
export const RULES_REVERTS: RevertTexts = {
  EpochPending: "The latest epoch can still be stopped. You can change the rules again once its claims are open.",
  NothingScheduled: "These rules count already, or somebody has taken them back.",
};
