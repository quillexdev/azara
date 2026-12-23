// Creates the wallets of one environment and hands each key to the one service that uses
// it. Runs on the work computer through scripts/create-wallets.mjs, so it may only need
// Node and viem. See docs/10 section 5.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AppEnv } from "@azara/chain/config";
import type { Address, Hex } from "@azara/protocol";
import { english, generateMnemonic, generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decrypt, encrypt, newPassword } from "./backup.ts";
import type { ContractName } from "./contracts/build.ts";
import { planContracts } from "./contracts/plan.ts";

const SERVICES = ["publisher", "attester", "ops"] as const;

export type Variable = { service: (typeof SERVICES)[number]; name: string; value: string };

/** The wallets, and the contracts that the Treasury will create with its first transactions. */
export type Addresses = Record<"Treasury" | "Publisher" | "Attester", Address> & Partial<Record<ContractName, Address>>;

export type Wallets = {
  environment: AppEnv;
  /** Nobody but the service may see these. */
  secrets: Variable[];
  /** What everybody may know. */
  addresses: Addresses;
};

const TREASURY_KEY = "DEPLOYER_PRIVATE_KEY";
const PUBLISHER_KEY = "PUBLISHER_PRIVATE_KEY";
const ATTESTER_KEY = "ATTESTER_PRIVATE_KEY";

export function createWallets(environment: AppEnv): Wallets {
  const keys = { treasury: generatePrivateKey(), publisher: generatePrivateKey(), attester: generatePrivateKey() };
  const phrase = environment === "production" ? "CANARY_MNEMONIC" : "TEST_MNEMONIC";
  return {
    environment,
    secrets: [
      { service: "publisher", name: PUBLISHER_KEY, value: keys.publisher },
      { service: "attester", name: ATTESTER_KEY, value: keys.attester },
      { service: "ops", name: TREASURY_KEY, value: keys.treasury },
      { service: "ops", name: phrase, value: generateMnemonic(english) },
    ],
    addresses: addressesOf(environment, keys),
  };
}

/**
 * The same wallets with a new Treasury, because every factory needs one that has never sent
 * anything. The operators stay, because the distributors that exist name them.
 */
export function replaceTreasury({ environment, secrets }: Wallets): Wallets {
  const keyOf = (wanted: string): Hex => {
    const found = secrets.find(({ name }) => name === wanted);
    if (found === undefined) throw new Error(`the backup has no ${wanted}`);
    return found.value as Hex;
  };
  const treasury = generatePrivateKey();
  return {
    environment,
    secrets: secrets.map((secret) => (secret.name === TREASURY_KEY ? { ...secret, value: treasury } : secret)),
    addresses: addressesOf(environment, { treasury, publisher: keyOf(PUBLISHER_KEY), attester: keyOf(ATTESTER_KEY) }),
  };
}

export function addressesOf(environment: AppEnv, keys: { treasury: Hex; publisher: Hex; attester: Hex }): Addresses {
  const addressOf = (key: Hex) => privateKeyToAccount(key).address.toLowerCase() as Address;
  const treasury = addressOf(keys.treasury);
  return {
    Treasury: treasury,
    Publisher: addressOf(keys.publisher),
    Attester: addressOf(keys.attester),
    ...Object.fromEntries(planContracts(environment, treasury).map(({ name, address }) => [name, address])),
  };
}

/** Where the variables go: to Railway, or into a folder. */
export type Target = {
  names(service: Variable["service"]): string[];
  set(variable: Variable): void;
};

/** Railway's own tool. It reads every value from its input, so no value is ever an argument. */
export function railwayTarget(environment: AppEnv, folder: string): Target {
  const railway = (args: string[], input = "") => {
    const words = ["variable", ...args, "--environment", environment];
    const options = { cwd: folder, encoding: "utf8", input } as const;
    // On Windows it is a .cmd file, which needs a shell. No word here needs quotes.
    const { status, stdout, stderr, error } =
      process.platform === "win32" ? spawnSync(["railway", ...words].join(" "), { ...options, shell: true }) : spawnSync("railway", words, options);
    if (status === 0) return stdout;
    const reason = error?.message ?? (input === "" ? stderr : stderr.replaceAll(input, "(hidden)"));
    throw new Error(`railway ${words.join(" ")} failed. ${reason.trim()}`);
  };
  return {
    names(service) {
      // The list holds the values too, so nothing of it may be shown. Sealed variables are there without a value.
      const output = railway(["list", "--service", service, "--json"]);
      try {
        return Object.keys(JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1)) as object);
      } catch {
        throw new Error(`railway did not list the variables of ${service} in a form that can be read`);
      }
    },
    set({ service, name, value }) {
      railway(["set", name, "--stdin", "--service", service, "--skip-deploys"], value);
    },
  };
}

/** One file for each service, for example `publisher.env`. */
export function folderTarget(folder: string): Target {
  const fileOf = (service: string) => path.join(folder, `${service}.env`);
  const read = (service: string) => (existsSync(fileOf(service)) ? readFileSync(fileOf(service), "utf8").split("\n").filter((line) => line !== "") : []);
  return {
    names: (service) => read(service).map((line) => line.slice(0, line.indexOf("="))),
    set({ service, name, value }) {
      mkdirSync(folder, { recursive: true });
      const others = read(service).filter((line) => !line.startsWith(`${name}=`));
      writeFileSync(fileOf(service), [...others, `${name}=${value}`, ""].join("\n"), { mode: 0o600 });
    },
  };
}

export type BackupFiles = { backup: string; password: string };

const filesOf = (environment: AppEnv, backups: string): BackupFiles => ({
  backup: path.join(backups, `${environment}.wallets.enc`), password: path.join(backups, `${environment}.password.txt`),
});

/** The wallets of an environment, from the backup that was written along with them. */
export function openBackup(environment: AppEnv, backups: string): Wallets {
  const { backup, password } = filesOf(environment, backups);
  const missing = [backup, password].filter((file) => !existsSync(file));
  if (missing.length > 0) throw new Error(`Nothing was changed, because the keys that stay are only in the backup: ${missing.join(" and ")} not found`);
  const wallets = JSON.parse(decrypt(readFileSync(backup, "utf8"), readPassword(password))) as Wallets;
  if (wallets.environment !== environment) throw new Error(`${backup} belongs to ${wallets.environment}`);
  return wallets;
}

/** Which wallets take the place of others. With `treasury`, no other service gets a new key. */
export type Rotation = "none" | "treasury" | "all";

/**
 * Writes the encrypted backup first, so that no key exists only in one place, and then
 * hands over the keys. Never replaces a wallet unless `rotation` says so, and even then the
 * old backup stays.
 */
export function storeWallets(
  { environment, secrets, addresses }: Wallets,
  { target, backups, rotation }: { target: Target; backups: string; rotation: Rotation },
): BackupFiles {
  const files = filesOf(environment, backups);
  const names = new Map(SERVICES.map((service) => [service, target.names(service)]));
  const taken = secrets.filter(({ service, name }) => names.get(service)?.includes(name) === true).map(({ service, name }) => `${name} of ${service}`);
  taken.push(...Object.values(files).filter(existsSync));
  if (taken.length > 0 && rotation === "none") {
    throw new Error(`${environment} has wallets already, and nothing was changed: ${taken.join(", ")}. Use --rotate to replace them`);
  }

  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const createdAt = new Date().toISOString();
  for (const file of Object.values(files)) {
    if (existsSync(file)) renameSync(file, path.join(backups, `${createdAt.replaceAll(":", "-")}.${path.basename(file)}`));
  }
  const content = JSON.stringify({ environment, createdAt, addresses, secrets }, null, 2);
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(files.password, `${newPassword()}\n`, options);
  writeFileSync(files.backup, encrypt(content, readPassword(files.password), `${environment} wallets`), options);
  if (decrypt(readFileSync(files.backup, "utf8"), readPassword(files.password)) !== content) throw new Error("the backup can't be opened again");

  // The operators' addresses become part of the factory for good. Nobody should have to copy them.
  const known: Variable[] = [
    { service: "ops", name: "PUBLISHER_ADDRESS", value: addresses.Publisher },
    { service: "ops", name: "ATTESTER_ADDRESS", value: addresses.Attester },
  ];
  const isNew = ({ name }: Variable) => rotation !== "treasury" || name === TREASURY_KEY;
  for (const variable of [...secrets, ...known].filter(isNew)) target.set(variable);
  return files;
}

export const readPassword = (file: string) => readFileSync(file, "utf8").trim();
