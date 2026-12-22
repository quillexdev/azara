// Operations: the first argument, or `OPS_COMMAND`, selects the command. Words after it
// belong to the command. See docs/11 section 4.
import { createLogger } from "@azara/shared";
import type { Command } from "./command.ts";

/** Loaded only when needed, because some of them bring a whole browser along. */
const COMMANDS: Record<string, () => Promise<{ default: Command }>> = {
  "contracts-build": () => import("./commands/contracts-build.ts"),
  "contracts-deploy": () => import("./commands/contracts-deploy.ts"),
  "contracts-verify": () => import("./commands/contracts-verify.ts"),
  "database-setup": () => import("./commands/database-setup.ts"),
  "distribute-gas": () => import("./commands/distribute-gas.ts"),
  "estimate-funding": () => import("./commands/estimate-funding.ts"),
  "preflight-rpc": () => import("./commands/preflight-rpc.ts"),
  "rehearsal-fund": () => import("./commands/rehearsal-fund.ts"),
  "rehearsal-reset": () => import("./commands/rehearsal-reset.ts"),
  status: () => import("./commands/status.ts"),
};

const words = process.argv.length > 2 ? process.argv.slice(2) : (process.env.OPS_COMMAND ?? "").trim().split(/\s+/);
const [name = "", ...args] = words;
const log = createLogger("ops", process.env.APP_ENV ?? "none", process.env.APP_COMMIT?.slice(0, 7) ?? "none");

const load = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
let code = 2;
if (load === undefined) {
  log.fatal(`there is no command "${name}". Available: ${Object.keys(COMMANDS).join(", ")}`);
} else {
  try {
    const { default: command } = await load();
    code = (await command(args)) ? 0 : 1;
  } catch (error) {
    log.fatal({ err: error, command: name }, "the command could not run");
    code = 1;
  }
}
// A connection that somebody left open must not keep a finished command alive.
process.exit(code);
