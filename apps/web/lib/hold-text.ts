// Why a period can't be paid out yet, in the words of docs/08 section 13.
import type { HoldCode } from "@azara/protocol/errors";

export const HOLD_TEXT: Record<HoldCode, string> = {
  POLICY_UNKNOWN: "The rules for this period haven't been published. The issuer needs to upload the policy file.",
  POLICY_MISMATCH:
    "The rules for this period name a different asset or network than this distributor, so it can't be computed. The issuer can schedule other operators to settle it.",
  RECONCILIATION_FAILED: "Balances computed from transfers don't match the token contract. The payout is on hold.",
  ATTESTER_REJECTED: "The two engines didn't agree, so nothing was paid. The pool is still in the distributor.",
  CANCELLED_BY_ISSUER: "The issuer stopped this epoch.",
  CAPACITY_EXCEEDED: "This period has more transfers than one epoch can hold.",
};
