// Opens an encrypted backup of the wallets again. It writes the keys into a new file and
// never prints them, so delete that file as soon as the keys are where they belong.
//
//   node services/ops/scripts/open-wallets.mjs <backup> <password file> <new file>
import { readFileSync, writeFileSync } from "node:fs";
import { decrypt } from "../src/backup.ts";

const [backup, password, target] = process.argv.slice(2);
if (target === undefined) {
  console.error("Name the backup, the file with its password, and a new file for the keys");
  process.exitCode = 1;
} else {
  try {
    const text = decrypt(readFileSync(backup, "utf8"), readFileSync(password, "utf8").trim());
    writeFileSync(target, `${text}\n`, { flag: "wx", mode: 0o600 });
    const { environment, addresses } = JSON.parse(text);
    console.log(`Wrote the keys of ${environment} to ${target}. Their addresses are:`);
    for (const [name, address] of Object.entries(addresses)) console.log(`${name.padEnd(14)}${address}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
