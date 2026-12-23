// The values of the running system in words, for the texts of content/. See content/README.md.
//
// While the API is silent, plain words take the place of a value. Every sentence still reads well with
// them, and the page says above its text that values are missing.
import type { Address } from "@azara/protocol";
import type { ConfigResponse, Verdict } from "@azara/protocol/api";
import { settings } from "@/lib/config.ts";
import { durationText } from "@/lib/format.ts";

type Config = Pick<ConfigResponse, "assets" | "periods" | "limits"> | null;

/** `ETH, WETH or USDG` */
export function listText(items: readonly string[], word: "or" | "and"): string {
  const last = items.at(-1) ?? "";
  return items.length < 2 ? last : `${items.slice(0, -1).join(", ")} ${word} ${last}`;
}

const rangeText = (from: number, to: number) => `${durationText(from)} to ${durationText(to)}`;

export const VALUES = {
  assets: (config: Config) => (config === null ? "one of the supported assets" : listText(config.assets.map(({ symbol }) => symbol), "or")),
  periods: (config: Config) => (config === null ? "one of a few fixed lengths" : listText(config.periods.map(durationText), "or")),
  roleDelay: (config: Config) => (config === null ? "a fixed time" : durationText(config.limits.roleDelay)),
  staleAfter: (config: Config) => (config === null ? "a fixed time" : durationText(config.limits.staleAfter)),
  reviewRange: (config: Config) =>
    config === null ? "a fixed range" : rangeText(config.limits.minReviewPeriod, config.limits.maxReviewPeriod),
  claimWindowRange: (config: Config) =>
    config === null ? "a fixed range" : rangeText(config.limits.minClaimWindow, config.limits.maxClaimWindow),
};

/** What may be said about each level of the second engine. See docs/05 section 3. */
export const ENGINE_TEXT: Record<Verdict["level"], string> = {
  rust: "Second engine: Rust.",
  "rattle-safe": "Second engine: Rattle. Its build proves memory safety.",
  "rattle-proved":
    "Second engine: Rattle. Its build proves that payouts never exceed the pool and follow the published formula.",
  unknown: "Second engine: a program that nobody has described yet.",
};

export type Factory =
  /** Without an answer of the API nobody has confirmed the address, but this build still knows it. */
  | { address: Address; isConfirmed: boolean }
  | { address: null; reason: "not-deployed" | "mismatch" };

/**
 * Somebody may need the factory exactly when Azara's servers are gone, so their silence doesn't hide
 * it. A server that names another one does, because then nobody knows which of them is right.
 */
export function factoryOf({ config, isMismatched }: { config: Pick<ConfigResponse, "contractsReady"> | null; isMismatched: boolean }): Factory {
  if (isMismatched) return { address: null, reason: "mismatch" };
  if (config?.contractsReady === false) return { address: null, reason: "not-deployed" };
  return { address: settings.factory, isConfirmed: config !== null };
}

/** What stands for `{{NAME}}` in the code of a text. A value that doesn't exist keeps its name. */
export function placeholdersOf(factory: Factory): Record<string, string> {
  return {
    CHAIN_ID: String(settings.chainId),
    RPC_URL: settings.rpcUrl,
    API_URL: settings.apiUrl,
    EXPLORER_URL: settings.explorerUrl ?? "EXPLORER_URL",
    FACTORY: factory.address ?? "FACTORY_ADDRESS",
    REPO_URL: settings.repoUrl,
  };
}

export type Endpoint = { method: string; path: string; summary: string };

/** What the API's own document lists, in the order of its groups and by path within a group. */
export function endpointsOf(paths: Record<string, Record<string, { summary: string; tags: string[] }>>): Endpoint[] {
  const all = Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, { summary, tags }]) => ({ method: method.toUpperCase(), path, summary, group: tags[0] ?? "" })),
  );
  const groups = [...new Set(all.map(({ group }) => group))];
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return all
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || byText(a.path, b.path) || byText(a.method, b.method))
    .map(({ method, path, summary }) => ({ method, path, summary }));
}

export function fillIn(code: string, values: Readonly<Record<string, string>>): string {
  return code.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => values[name] ?? placeholder);
}
