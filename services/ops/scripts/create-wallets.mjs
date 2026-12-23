// Creates the wallets of one environment on the work computer. The keys go straight into
// Railway and into an encrypted backup, and only addresses are printed. See docs/10 section 5.
//
//   mkdir .run/wallets
//   pnpm --dir .run/wallets --ignore-workspace add --save-exact viem@2.58.14
//   node services/ops/scripts/create-wallets.mjs --environment <rehearsal|staging|production>
//
//   --rotate               replaces wallets that exist. The old backup stays under another name
//   --rotate-treasury      replaces only the Treasury, for another factory. Needs the backup
//   --to-folder <folder>   writes the variables into files instead of Railway
//   --backups <folder>     where the backup goes, .secrets of the repository by default
import { existsSync, readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { findStrangers } from "../src/lockfile.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const VIEM = "2.58.14";

/** The repository has no installed packages on this computer, so viem has a folder of its own. */
function prepareViem() {
  const own = path.join(ROOT, ".run/wallets/package.json");
  const isSeparate = existsSync(path.join(path.dirname(own), "node_modules/viem"));
  let version;
  try {
    ({ version } = createRequire(isSeparate ? own : import.meta.url)("viem/package.json"));
  } catch {
    // The message below says what to do.
  }
  if (version !== VIEM) {
    throw new Error(
      `viem ${VIEM} is needed, and ${version ?? "none"} was found. Create the folder .run/wallets, then run: ` +
        `pnpm --dir .run/wallets --ignore-workspace add --save-exact viem@${VIEM}`,
    );
  }
  if (!isSeparate) return;
  const [theirs, ours] = [path.dirname(own), ROOT].map((folder) => readFileSync(path.join(folder, "pnpm-lock.yaml"), "utf8"));
  const strangers = findStrangers(theirs, ours);
  if (strangers.length > 0) {
    throw new Error(
      `No wallets were made, because .run/wallets has packages that pnpm-lock.yaml of this repository doesn't: ${strangers.join(", ")}. ` +
        "Add them there in the locked version, with the same command.",
    );
  }
  const parentURL = pathToFileURL(own).href;
  registerHooks({
    resolve: (specifier, context, next) => next(specifier, /^viem(\/|$)/.test(specifier) ? { ...context, parentURL } : context),
  });
}

try {
  const { values } = parseArgs({
    options: {
      environment: { type: "string" },
      rotate: { type: "boolean", default: false },
      "rotate-treasury": { type: "boolean", default: false },
      "to-folder": { type: "string" },
      backups: { type: "string", default: path.join(ROOT, ".secrets") },
    },
  });
  const { environment, rotate, backups } = values;
  if (!["rehearsal", "staging", "production"].includes(environment)) {
    throw new Error("Say which environment: --environment rehearsal, staging or production");
  }
  prepareViem();
  const { createWallets, folderTarget, openBackup, railwayTarget, replaceTreasury, storeWallets } = await import("../src/wallets.ts");
  const target = values["to-folder"] === undefined ? railwayTarget(environment, ROOT) : folderTarget(values["to-folder"]);
  const isTreasuryOnly = values["rotate-treasury"];
  const wallets = isTreasuryOnly ? replaceTreasury(openBackup(environment, backups)) : createWallets(environment);
  const files = storeWallets(wallets, { target, backups, rotation: isTreasuryOnly ? "treasury" : rotate ? "all" : "none" });
  for (const [name, address] of Object.entries(wallets.addresses)) console.log(`${name.padEnd(14)}${address}`);
  console.log(`\nBackup    ${files.backup}\nPassword  ${files.password}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
