// Operations: the first argument, or `OPS_COMMAND`, selects the command. Words after it
// belong to the command. See docs/11 section 4.
import { createLogger } from "@azara/shared";
import type { Command } from "./command.ts";

const STOP_WITHIN_MS = 25_000;

/** Loaded only when needed, because some of them bring a whole browser along. */
const COMMANDS: Record<string, () => Promise<{ default: Command }>> = {
  acceptance: () => import("./commands/acceptance.ts"),
  autopilot: () => import("./commands/autopilot.ts"),
  backup: () => import("./commands/backup.ts"),
  canary: () => import("./commands/canary.ts"),
  "compare-engines": () => import("./commands/compare-engines.ts"),
  "contracts-build": () => import("./commands/contracts-build.ts"),
  "contracts-deploy": () => import("./commands/contracts-deploy.ts"),
  "contracts-verify": () => import("./commands/contracts-verify.ts"),
  "database-setup": () => import("./commands/database-setup.ts"),
  "distribute-gas": () => import("./commands/distribute-gas.ts"),
  "drift-check": () => import("./commands/drift-check.ts"),
  "estimate-funding": () => import("./commands/estimate-funding.ts"),
  "gate-mainnet": () => import("./commands/gate-mainnet.ts"),
  notice: () => import("./commands/notice.ts"),
  "preflight-rpc": () => import("./commands/preflight-rpc.ts"),
  "recompute-audit": () => import("./commands/recompute-audit.ts"),
  "rehearsal-fund": () => import("./commands/rehearsal-fund.ts"),
  "rehearsal-reset": () => import("./commands/rehearsal-reset.ts"),
  "release-hold": () => import("./commands/release-hold.ts"),
  restore: () => import("./commands/restore.ts"),
  "retry-step": () => import("./commands/retry-step.ts"),
  status: () => import("./commands/status.ts"),
};

const words = process.argv.length > 2 ? process.argv.slice(2) : (process.env.OPS_COMMAND ?? "").trim().split(/\s+/);
const [name = "", ...args] = words;
const log = createLogger("ops", process.env.APP_ENV ?? "none", process.env.APP_COMMIT?.slice(0, 7) ?? "none");

const stop = new AbortController();
const stopFor = (reason: string) => () => {
  if (stop.signal.aborted) return;
  log.info({ reason, command: name }, "stopping");
  stop.abort(new Error(`received ${reason}`));
  setTimeout(() => process.exit(1), STOP_WITHIN_MS).unref();
};
// The same signal can arrive twice, from the shell and from a parent that passes it on. If
// nobody listened any more, the second one would cut the cleaning up short.
process.on("SIGTERM", stopFor("SIGTERM"));
process.on("SIGINT", stopFor("SIGINT"));
// The autopilot runs suites as programs of their own, and none may go on without it.
process.on("disconnect", stopFor("the end of the autopilot"));

const load = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
let code = 2;
if (load === undefined) {
  log.fatal(`there is no command "${name}". Available: ${Object.keys(COMMANDS).join(", ")}`);
} else {
  try {
    const { default: command } = await load();
    code = (await command(args, stop.signal)) ? 0 : 1;
  } catch (error) {
    log.fatal({ err: error, command: name }, "the command could not run");
    code = 1;
  }
}
// A connection that somebody left open must not keep a finished command alive.
process.exit(code);
