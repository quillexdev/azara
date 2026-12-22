// What `Schedule new rules` asks for beyond the rules of the wizard.
import { hashPolicy } from "@azara/protocol";
import type { DistributorResponse } from "@azara/protocol/api";
import { durationText } from "@/lib/format.ts";
import { readPolicy } from "@/lib/policy-form/policy.ts";
import type { PolicyContext, PolicyEntries } from "@/lib/policy-form/policy.ts";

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
