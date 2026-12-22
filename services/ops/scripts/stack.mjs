// Starts a complete Azara on the workbench, with a new chain, database and wallets.
//
//   node services/ops/scripts/stack.mjs                    runs until it is stopped
//   node services/ops/scripts/stack.mjs -- <command>       runs the command with the variables of ops, then stops
//
//   --staging          periods of ten minutes, and a safe block that is fifteen minutes old, so the first
//                      fifteen minutes have none
//   --empty            no contracts and no money yet, as after rehearsal-reset
//   --web              the website as well, which takes a minute to build
//   --logs <folder>    keeps what the programs write
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { startStack } from "../src/testing/stack.ts";

/** Values that never appear on a screen or in a log. */
const SECRET = /PASSWORD|SECRET|KEY|MNEMONIC|DATABASE/;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    staging: { type: "boolean", default: false }, empty: { type: "boolean", default: false }, web: { type: "boolean", default: false },
    logs: { type: "string" },
  },
});
const stopped = new Promise((resolve) => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => resolve(130));
});

let code;
const starting = startStack({ appEnv: values.staging ? "staging" : "rehearsal", isEmpty: values.empty, hasWebsite: values.web, logs: values.logs });
try {
  // Whoever stops it while it starts must not wait. Everything is undone on the way out.
  const stack = await Promise.race([starting, stopped]);
  if (typeof stack === "number") {
    code = stack;
  } else {
    console.log(`Azara is running. The variables for ops are in ${stack.envFile}`);
    for (const [name, value] of Object.entries(stack.env)) console.log(`${name}=${SECRET.test(name) ? "(only in the file)" : value}`);
    const [file, ...args] = positionals;
    if (file === undefined) {
      code = await stopped;
    } else {
      const child = spawn(file, args, { env: { ...process.env, ...stack.env }, stdio: "inherit" });
      const ended = new Promise((resolve) => {
        child.once("error", (error) => {
          console.error(error.message);
          resolve(127);
        });
        child.once("exit", (status) => resolve(status ?? 1));
      });
      code = await Promise.race([ended, stopped]);
      child.kill("SIGTERM");
    }
    await stack.stop();
  }
} catch (error) {
  console.error(error);
  code = 1;
}
process.exit(code);
