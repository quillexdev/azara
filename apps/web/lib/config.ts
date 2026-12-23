// The settings this build was made with. Next replaces every `process.env.NEXT_PUBLIC_…` by
// its value, so each name has to be written out in full. See docs/11 section 7.
import type { Address } from "@azara/protocol";

export type AppEnv = "rehearsal" | "staging" | "production";

export type Settings = {
  env: AppEnv;
  chainId: number;
  /** Base addresses never end with a slash. */
  apiUrl: string;
  rpcUrl: string;
  /** Null on the private chain, which has no explorer. */
  explorerUrl: string | null;
  factory: Address;
  /** Those that Azara has replaced. The distributors that they created still count. */
  olderFactories: Address[];
  siteUrl: string;
  repoUrl: string;
};

/** Robinhood Chain. Production runs there, and nothing else does. */
const MAIN_CHAIN_ID = "4663";
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];

/** Checks everything at once, and names each variable that is wrong but never shows its value. */
export function readSettings(variables: Record<string, string | undefined>): Settings {
  const problems: string[] = [];
  const read = <T>(name: string, rule: string, parse: (value: string) => T | null): T | null => {
    const parsed = parse(variables[name]?.trim() ?? "");
    if (parsed === null) problems.push(`${name} must be ${rule}`);
    return parsed;
  };
  const url = (name: string) => read(name, "an https address", parseUrl);

  const env = read("NEXT_PUBLIC_APP_ENV", "rehearsal, staging or production", parseEnv);
  const chainId = read("NEXT_PUBLIC_CHAIN_ID", "the chain of this environment", (value) =>
    /^[1-9]\d*$/.test(value) && (env === "production") === (value === MAIN_CHAIN_ID) ? Number(value) : null,
  );
  const factory = read("NEXT_PUBLIC_FACTORY_ADDRESS", "an address", parseAddress);
  const olderFactories = read("NEXT_PUBLIC_OLDER_FACTORIES", "a list of addresses, separated by commas", parseAddresses);
  const apiUrl = url("NEXT_PUBLIC_API_URL");
  const rpcUrl = url("NEXT_PUBLIC_RPC_URL");
  const siteUrl = url("NEXT_PUBLIC_SITE_URL");
  const repoUrl = url("NEXT_PUBLIC_REPO_URL");
  const hasExplorer = (variables.NEXT_PUBLIC_EXPLORER_URL ?? "") !== "";
  const explorerUrl = hasExplorer ? url("NEXT_PUBLIC_EXPLORER_URL") : null;

  if (
    env === null || chainId === null || factory === null || olderFactories === null ||
    apiUrl === null || rpcUrl === null || siteUrl === null || repoUrl === null || problems.length > 0
  ) {
    throw new Error(`The settings of the web app are not complete: ${problems.join(", ")}`);
  }
  return { env, chainId, apiUrl, rpcUrl, explorerUrl, factory, olderFactories, siteUrl, repoUrl };
}

function parseEnv(value: string): AppEnv | null {
  return value === "rehearsal" || value === "staging" || value === "production" ? value : null;
}

function parseAddress(value: string): Address | null {
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? (value.toLowerCase() as Address) : null;
}

function parseAddresses(value: string): Address[] | null {
  const words = value.split(",").map((word) => word.trim()).filter((word) => word !== "");
  const addresses = words.map(parseAddress).filter((address) => address !== null);
  return addresses.length === words.length ? addresses : null;
}

function parseUrl(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const { protocol, hostname } = new URL(value);
  const isSafe = protocol === "https:" || (protocol === "http:" && LOCAL_HOSTS.includes(hostname));
  return isSafe ? value.replace(/\/+$/, "") : null;
}

export const settings = readSettings({
  NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV,
  NEXT_PUBLIC_CHAIN_ID: process.env.NEXT_PUBLIC_CHAIN_ID,
  NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
  NEXT_PUBLIC_RPC_URL: process.env.NEXT_PUBLIC_RPC_URL,
  NEXT_PUBLIC_EXPLORER_URL: process.env.NEXT_PUBLIC_EXPLORER_URL,
  NEXT_PUBLIC_FACTORY_ADDRESS: process.env.NEXT_PUBLIC_FACTORY_ADDRESS,
  NEXT_PUBLIC_OLDER_FACTORIES: process.env.NEXT_PUBLIC_OLDER_FACTORIES,
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  NEXT_PUBLIC_REPO_URL: process.env.NEXT_PUBLIC_REPO_URL,
});

/** Links into the explorer. Null where there is none, so that no dead link is shown. */
export const explorer = {
  address: (address: Address) => linkTo("address", address),
  transaction: (hash: string) => linkTo("tx", hash),
  /** Who holds a token, the largest holder first. */
  holders: (token: Address) => linkTo("token", `${token}?tab=holders`),
};

function linkTo(kind: "address" | "tx" | "token", id: string): string | null {
  return settings.explorerUrl === null ? null : `${settings.explorerUrl}/${kind}/${id}`;
}
