// Has a held period computed again, for example `release-hold 0x…` after the cause of an
// `ATTESTER_REJECTED` was found, or after a limit was raised. See docs/14 section 2.
import { lowercaseAddress } from "@azara/chain/config";
import { defineCommand } from "../command.ts";
import { releaseHold } from "../holds.ts";

export default defineCommand({
  name: "release-hold",
  variables: {},
  run: async ({ args: [distributor], database }) => {
    const address = lowercaseAddress.parse(distributor);
    return { passed: true, summary: { distributor: address, ...(await releaseHold(database.db, address)) } };
  },
});
