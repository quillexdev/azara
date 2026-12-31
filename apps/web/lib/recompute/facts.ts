import type { EpochResponse } from "@azara/protocol/api";
import type { Facts } from "./run.ts";

export function factsOf({ asset, payees, ledgerBytes, tx }: EpochResponse): Facts {
  return { proposeTx: tx.propose, asset, token: payees.kind === "holders" ? payees.token : null, ledgerBytes };
}
