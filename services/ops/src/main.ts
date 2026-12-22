// Operations: `OPS_COMMAND` or the first argument selects the command. See
// docs/11 section 4.
import { preflightRpc } from "./commands/preflight-rpc.ts";

const COMMANDS: Record<string, () => Promise<void>> = {
  "preflight-rpc": preflightRpc,
};

const name = process.argv[2] ?? process.env.OPS_COMMAND ?? "";
const command = COMMANDS[name];
if (command === undefined) {
  console.error(`unknown command "${name}". Available: ${Object.keys(COMMANDS).join(", ")}`);
  process.exitCode = 2;
} else {
  await command();
}
