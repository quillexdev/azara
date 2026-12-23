// Settings that every service reads the same way from its variables. See docs/11 section 7.
import { isAddress, isDecimal, parseAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { z } from "zod";
import type { SafeMode } from "./blocks.ts";

export type AppEnv = "rehearsal" | "staging" | "production";

export type Asset = {
  /** The zero address stands for ETH. */
  address: Address;
  symbol: string;
  name: string;
  decimals: number;
  /** The most one epoch pays out, in the smallest unit. */
  maxPool: bigint;
};

export type ChainConfig = {
  appEnv: AppEnv;
  chainId: number;
  factory: Address;
  /** What Azara deployed before that. Their distributors are served for as long as they name our operators. */
  olderFactories: Address[];
  assets: Asset[];
  allowedPeriods: bigint[];
  safeMode: SafeMode;
  explorerUrl: string | null;
  explorerApiUrl: string | null;
  requestsPerSecond: number;
  /** The most transfers and the most recipients in one epoch. */
  maxTransfers: number;
  maxRecipients: number;
};

const CHAIN_IDS = { rehearsal: 46630, staging: 46630, production: 4663 } as const;

/** Addresses that S1 checked on chain. Assets with an address of their own come from SUPPORTED_ASSETS. */
const KNOWN_ASSETS: Record<number, Record<string, Omit<Asset, "maxPool">>> = {
  4663: {
    ETH: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 },
    WETH: { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
    USDG: { address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", symbol: "USDG", name: "Global Dollar", decimals: 6 },
  },
  46630: {
    ETH: { address: ZERO_ADDRESS, symbol: "ETH", name: "Ether", decimals: 18 },
    WETH: { address: "0x7943e237c7f95da44e0301572d358911207852fa", symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
  },
};

export const lowercaseAddress = z.string().transform((value, context) => {
  const address = value.toLowerCase();
  if (isAddress(address)) return address;
  context.addIssue({ code: "custom", message: "must be an address" });
  return z.NEVER;
});

/** Addresses separated by commas, or nothing. */
export const addressList = z
  .string()
  .default("")
  .transform((list) => list.split(",").map((address) => address.trim()).filter((address) => address !== ""))
  .pipe(z.array(lowercaseAddress));

/** An empty variable means the same as a missing one. */
export const optionalUrl = z
  .union([z.literal(""), z.url()])
  .optional()
  .transform((value) => (value === undefined || value === "" ? null : value));

export const urlList = z
  .string()
  .transform((value) => value.split(",").map((url) => url.trim()).filter((url) => url !== ""))
  .pipe(z.array(z.url()).min(1));

/** Where everybody reaches the API of this environment. */
export const publicUrl = z.url().transform((url) => url.replace(/\/+$/, ""));

/** Where a publisher says on chain that everybody finds a ledger. */
export const ledgerUrl = (publicApiUrl: string, dataHash: Hex): string => `${publicApiUrl}/v1/ledgers/${dataHash}`;

/** The message never repeats the value, and neither does any log. */
export const privateKey = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "must be a private key with 64 hexadecimal digits")
  .transform((value) => value as Hex);

export const weiAmount = z.string().refine(isDecimal, "must be an amount in wei").transform(BigInt);

export const chainVariables = {
  APP_ENV: z.enum(["rehearsal", "staging", "production"]),
  CHAIN_ID: z.coerce.number().int(),
  FACTORY_ADDRESS: lowercaseAddress,
  /** Separated by commas. A database that is filled again from nothing finds their distributors only with this. */
  OLDER_FACTORIES: addressList,
  /** Symbols of known assets, or `symbol:address:decimals:name` for the test assets. */
  SUPPORTED_ASSETS: z.string().min(1),
  /** The most one epoch pays out per asset, for example `ETH=2,USDG=5000`. */
  MAX_POOL: z.string().min(1),
  ALLOWED_PERIODS: z.string().regex(/^\d+(,\d+)*$/, "must be seconds separated by commas"),
  SAFE_MODE: z.enum(["tag", "age"]),
  SAFE_LAG_SECONDS: z.string().refine(isDecimal, "must be a number of seconds").default("1200"),
  EXPLORER_URL: optionalUrl,
  EXPLORER_API_URL: optionalUrl,
  RPC_REQUESTS_PER_SECOND: z.coerce.number().positive().default(5),
  /**
   * The most transfers and recipients in one epoch, from docs/02 section 7. An epoch with more
   * waits until an operator raises the limit, in every service at once. Never lower them again,
   * because an older epoch could not be computed any more.
   */
  MAX_EPOCH_TRANSFERS: z.coerce.number().int().positive().default(500_000),
  MAX_EPOCH_RECIPIENTS: z.coerce.number().int().positive().default(100_000),
};

/** The limits by symbol, still as text. An entry that isn't understood must not count as another limit. */
function splitLimits(list: string): Map<string, string> {
  const limits = new Map<string, string>();
  for (const [index, entry] of list.split(",").entries()) {
    const [symbol = "", amount = "", ...rest] = entry.split("=").map((part) => part.trim());
    // Without this, `USDG=5,000` would be a limit of 5.
    if (symbol === "" || amount === "" || rest.length > 0 || limits.has(symbol)) {
      throw new Error(`MAX_POOL: entry ${index + 1} has to look like ETH=2, once for each asset`);
    }
    limits.set(symbol, amount);
  }
  return limits;
}

function parseLimit(amount: string, decimals: number, index: number): bigint {
  try {
    return parseAmount(amount, decimals);
  } catch (error) {
    throw new Error(`MAX_POOL: the amount for entry ${index + 1} of SUPPORTED_ASSETS is wrong, ${error instanceof Error ? error.message : "unknown"}`, { cause: error });
  }
}

function parseAssets(chainId: number, list: string, limits: string): Asset[] {
  const maxPools = splitLimits(limits);
  return list.split(",").map((entry, index) => {
    const [symbol = "", address, decimals, name] = entry.trim().split(":");
    const known = KNOWN_ASSETS[chainId]?.[symbol];
    const custom = address?.toLowerCase();
    const asset =
      custom === undefined
        ? known
        : isAddress(custom) && name !== undefined && isDecimal(decimals ?? "")
          ? { address: custom, symbol, name, decimals: Number(decimals) }
          : undefined;
    if (asset === undefined) throw new Error(`SUPPORTED_ASSETS: entry ${index + 1} is not known on this chain`);
    const maxPool = maxPools.get(symbol);
    if (maxPool === undefined) throw new Error(`MAX_POOL has no limit for entry ${index + 1} of SUPPORTED_ASSETS`);
    return { ...asset, maxPool: parseLimit(maxPool, asset.decimals, index) };
  });
}

export function readChainConfig(variables: z.infer<z.ZodObject<typeof chainVariables>>): ChainConfig {
  const { APP_ENV: appEnv, CHAIN_ID: chainId } = variables;
  if (CHAIN_IDS[appEnv] !== chainId) throw new Error("CHAIN_ID does not belong to APP_ENV");
  if (appEnv === "production" && variables.SUPPORTED_ASSETS.includes(":")) {
    throw new Error("SUPPORTED_ASSETS: production accepts only the assets that were checked on chain");
  }
  return {
    appEnv,
    chainId,
    factory: variables.FACTORY_ADDRESS,
    olderFactories: variables.OLDER_FACTORIES,
    assets: parseAssets(chainId, variables.SUPPORTED_ASSETS, variables.MAX_POOL),
    allowedPeriods: variables.ALLOWED_PERIODS.split(",").map(BigInt),
    safeMode:
      variables.SAFE_MODE === "tag" ? { kind: "tag" } : { kind: "age", seconds: BigInt(variables.SAFE_LAG_SECONDS) },
    explorerUrl: variables.EXPLORER_URL,
    explorerApiUrl: variables.EXPLORER_API_URL,
    requestsPerSecond: variables.RPC_REQUESTS_PER_SECOND,
    maxTransfers: variables.MAX_EPOCH_TRANSFERS,
    maxRecipients: variables.MAX_EPOCH_RECIPIENTS,
  };
}

/** The value limit from docs/13 section 5. Assets without a limit are not paid out at all. */
export function maxPoolOf(config: Pick<ChainConfig, "assets">, asset: Address): bigint {
  return config.assets.find(({ address }) => address === asset)?.maxPool ?? 0n;
}

/** Whether an epoch pays out what was there. Half a percent may be missing, for what arrived in the last moment. */
export function isFullPool(pool: bigint, free: bigint, maxPool: bigint): boolean {
  return pool * 1_000n >= (free < maxPool ? free : maxPool) * 995n;
}

/** An amount in millionths of what one epoch may pay out, so that amounts of different assets can be compared. */
export function weighAmount(config: Pick<ChainConfig, "assets">, asset: Address, amount: bigint): bigint {
  const maxPool = maxPoolOf(config, asset);
  return maxPool === 0n ? 0n : (amount * 1_000_000n) / maxPool;
}

/** Every limit by symbol, in the smallest unit. Both operators report theirs, so that anybody can compare them. */
export function listMaxPools({ assets }: ChainConfig): Record<string, string> {
  return Object.fromEntries(assets.map(({ symbol, maxPool }) => [symbol, String(maxPool)]));
}
