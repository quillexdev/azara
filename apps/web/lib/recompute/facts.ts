import type { EpochResponse, Recipients } from "@azara/protocol/api";
import type { Facts } from "./run.ts";

/** `recipients` belongs to the rules of today. An older epoch may have paid the holders of another token. */
export function factsOf({ asset, policy, ledgerBytes, tx }: EpochResponse, recipients: Recipients | null): Facts {
  const holdersOf = policy?.mode === "holders-twab" ? policy.token : null;
  const token = recipients?.kind === "holders" && recipients.token.address === holdersOf ? recipients.token : null;
  return { proposeTx: tx.propose, asset, token, ledgerBytes };
}
