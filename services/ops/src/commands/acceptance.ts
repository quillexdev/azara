// `acceptance <suite>` plays the scenarios of docs/12 against the real services of this environment.
// `acceptance <suite> <ID> …` plays only some of them, which never counts as a run of the suite.
import { allSuite } from "../acceptance/all.ts";
import { chainSuite } from "../acceptance/chain/index.ts";
import { contentSuite } from "../acceptance/content/index.ts";
import { contractsSuite } from "../acceptance/contracts.ts";
import { apiSuite } from "../acceptance/endpoints/index.ts";
import { engineSuite } from "../acceptance/engine.ts";
import { faultSuite } from "../acceptance/faults/index.ts";
import { launchSuite } from "../acceptance/launch.ts";
import { preContractSuite } from "../acceptance/pre-contract.ts";
import { webSuite } from "../acceptance/web/index.ts";
import { defineCommand } from "../command.ts";
import type { Command } from "../command.ts";

/** A suite has a command of its own, because each needs other variables. */
const SUITES: Record<string, Command> = {
  all: defineCommand({ name: "acceptance", ...allSuite }),
  api: defineCommand({ name: "acceptance", ...apiSuite }),
  chain: defineCommand({ name: "acceptance", ...chainSuite }),
  content: defineCommand({ name: "acceptance", ...contentSuite }),
  contracts: defineCommand({ name: "acceptance", ...contractsSuite }),
  engine: defineCommand({ name: "acceptance", ...engineSuite }),
  faults: defineCommand({ name: "acceptance", ...faultSuite }),
  launch: defineCommand({ name: "acceptance", ...launchSuite }),
  "pre-contract": defineCommand({ name: "acceptance", ...preContractSuite }),
  web: defineCommand({ name: "acceptance", ...webSuite }),
};

const acceptance: Command = (args, signal) => {
  const [name = ""] = args;
  const suite = Object.hasOwn(SUITES, name) ? SUITES[name] : undefined;
  if (suite === undefined) throw new Error(`there is no suite "${name}". Available: ${Object.keys(SUITES).join(", ")}`);
  return suite(args, signal);
};

export default acceptance;
