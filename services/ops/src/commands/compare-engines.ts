// Runs both engines over the ledger of one epoch: `compare-engines <distributor> <epoch>`. This is
// the first question after an `ATTESTER_REJECTED`. See docs/14 section 2.
import { lowercaseAddress } from "@azara/chain/config";
import { z } from "zod";
import { defineCommand } from "../command.ts";
import { chainAccess, openChain } from "../context.ts";
import { compareEngines } from "../engines.ts";

export default defineCommand({
  name: "compare-engines",
  variables: chainAccess,
  run: async ({ env, args: [distributor, epochId], database: { db }, log, signal }) => {
    const [address, id] = [lowercaseAddress.parse(distributor), z.coerce.bigint().positive().parse(epochId)];
    const { client } = await openChain(env, { log, signal });
    return await compareEngines({ db, client, signal }, address, id);
  },
});
