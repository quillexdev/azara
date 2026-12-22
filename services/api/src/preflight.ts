// Finds out whether shares can be computed from a token, before anybody builds on it. The token
// can be any contract at all, and every visitor can ask, so all of this is limited and remembered.
import { randomBytes } from "node:crypto";
import { applyTransfer } from "@azara/chain/balances";
import type { Balances } from "@azara/chain/balances";
import { blockTime, firstBlockAtOrAfter } from "@azara/chain/blocks";
import type { BlockTime } from "@azara/chain/blocks";
import { creationBlock } from "@azara/chain/explorer";
import type { Holder } from "@azara/chain/explorer";
import { parseTransfer, readLogs, transferTopics } from "@azara/chain/logs";
import { reconcile } from "@azara/chain/reconcile";
import { MAX_TRANSFERS } from "@azara/chain/snapshot";
import { cleanText, readToken } from "@azara/chain/token";
import { tokens } from "@azara/db/schema";
import { AzaraError, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Transfer } from "@azara/protocol";
import type { Asset, PreflightReason, PreflightResponse } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { decodeFunctionResult, encodeFunctionData, erc20Abi } from "viem";
import type { ApiContext } from "./context.ts";
import { createCache, createQueue, fromChain } from "./flow.ts";
import { ask } from "./strangers.ts";

const DAY = 86_400n;
/** docs/02 section 7: a token may use 60% of what one epoch can hold, so that it can grow. */
const MOST_PER_PERIOD = (MAX_TRANSFERS * 6) / 10;
/** Without an explorer the holders come from the whole history. Longer ones would take minutes. */
const LONGEST_HISTORY = 100_000;
const LARGEST_HOLDERS = 20;

/** Burned tokens lie at these addresses. Nobody has a key for them. */
const BURN_ADDRESSES: readonly Address[] = [
  "0x000000000000000000000000000000000000dead",
  "0xdead000000000000000042069420694206942069",
  "0xdeaddeaddeaddeaddeaddeaddeaddeaddeaddead",
  "0x0000000000000000000000000000000000000001",
];

const MINUTE_MS = 60_000;
const ANSWER_WITHIN_MS = 45_000;
const WORK_AT_MOST_MS = 3 * MINUTE_MS;
const AT_ONCE = 2;
const LONGEST_LINE = 20;
const CACHED_TOKENS = 1_000;

type Projection = PreflightResponse["projections"][number];
type LargeContract = PreflightResponse["contracts"][number];

export type Measured = {
  /** Null when the address isn't an ERC-20 token. */
  token: Asset | null;
  /** Empty when the token can be used. */
  reasons: PreflightReason[];
  totalSupply: bigint | null;
  transfers24h: number | null;
  projections: Projection[];
  /** The newest block that was looked at. */
  at: BlockTime;
};

export type Preflight = {
  /** What decides whether a policy may name the token. */
  measure(token: Address): Promise<Measured>;
  /** Also finds the contracts among the largest holders. */
  inspect(token: Address): Promise<Measured & { contracts: LargeContract[] }>;
};

export function createPreflight({ config, db, strangers: client, explorer, log }: ApiContext): Preflight {
  const inTurn = createQueue(AT_ONCE, LONGEST_LINE);
  const dayStart = createCache<bigint>({ size: 1, keepMs: () => 5 * MINUTE_MS });
  const measured = createCache<Measured>({
    size: CACHED_TOKENS,
    keepMs: ({ reasons }) => (reasons.length === 0 ? 10 * MINUTE_MS : MINUTE_MS / 2),
  });
  const held = createCache<LargeContract[] | null>({ size: CACHED_TOKENS, keepMs: () => 10 * MINUTE_MS });

  async function measure(token: Address): Promise<Measured> {
    const [known] = await db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, token));
    const result = await fromChain(measured(token, () => inTurn(() => look(token))), ANSWER_WITHIN_MS);
    // What the indexer and the publisher learned from the whole history counts for more than one day.
    if (known?.status === "unreliable") return refuse(result, "BALANCES_DONT_RECONCILE");
    if (known?.status === "over_capacity") return refuse(result, "CAPACITY");
    return result;
  }

  return {
    measure,
    async inspect(token) {
      const result = await measure(token);
      const { totalSupply, reasons } = result;
      if (totalSupply === null || reasons.length > 0) return { ...result, contracts: [] };
      const contracts = await fromChain(held(token, () => inTurn(() => findContracts(token, totalSupply))), ANSWER_WITHIN_MS);
      return contracts === null ? { ...refuse(result, "BALANCES_DONT_RECONCILE"), contracts: [] } : { ...result, contracts };
    },
  };

  /** Asks the token about itself and counts what it did in the last 24 hours. */
  async function look(token: Address): Promise<Measured> {
    const at = await blockTime(client, "latest");
    const totalSupply = await readSupply(token);
    const nothing = { token: null, reasons: [], totalSupply: null, transfers24h: null, projections: [], at };
    if (totalSupply === null) return refuse(nothing, "NOT_ERC20");
    const info = await readToken(client, token);
    if (info === null) throw new Error(`${token} answered as a token before, but not now`);

    const described = { ...nothing, token: info, totalSupply };
    const fromBlock = await dayStart("day", () => firstBlockAtOrAfter(client, at.timestamp - DAY));
    const transfers24h = await visitTransfers(token, fromBlock, at.number, MOST_PER_PERIOD);
    if (transfers24h === null) return refuse(described, "CAPACITY");
    const projections = config.allowedPeriods.map((period) => {
      const transfers = Number((BigInt(transfers24h) * period + DAY - 1n) / DAY);
      return { periodSeconds: Number(period), transfers, fits: transfers <= MOST_PER_PERIOD };
    });
    const result = { ...described, transfers24h, projections };
    return projections.some(({ fits }) => fits) ? result : refuse(result, "CAPACITY");
  }

  /** The total supply, or null when the address lacks something that every ERC-20 token has. */
  async function readSupply(token: Address): Promise<bigint | null> {
    const [supply, balance, decimals] = await ask(client, [
      { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "totalSupply" }) },
      { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [token] }) },
      { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "decimals" }) },
    ]);
    const places = decode("decimals", decimals);
    const isToken = decode("balanceOf", balance) !== null && places !== null && places <= 255n;
    return isToken ? decode("totalSupply", supply) : null;
  }

  /** Goes through the transfers in these blocks and counts them. Stops with null once there are more than `most`. */
  async function visitTransfers(
    token: Address, fromBlock: bigint, toBlock: bigint, most: number, visit?: (transfer: Transfer) => void,
  ): Promise<number | null> {
    let count = 0;
    const tooMany = new Error(`${token} has more than ${most} transfers`);
    const query = { address: token, topics: transferTopics(), fromBlock, toBlock, signal: AbortSignal.timeout(WORK_AT_MOST_MS) };
    try {
      await readLogs(client, query, (logs) => {
        for (const event of logs) {
          const transfer = parseTransfer(event);
          if (transfer === null) continue;
          count += 1;
          visit?.(transfer);
        }
        return count > most ? Promise.reject(tooMany) : Promise.resolve();
      });
    } catch (error) {
      if (error !== tooMany) throw error;
      return null;
    }
    return count;
  }

  /** The contracts among the largest holders, or null when the token's transfers don't add up to its balances. */
  async function findContracts(token: Address, supply: bigint): Promise<LargeContract[] | null> {
    const holders = await askExplorer(token) ?? await replayHistory(token);
    return holders?.filter(isWorthShowing).map((holder) => describe(holder, supply)) ?? null;
  }

  async function askExplorer(token: Address): Promise<Holder[] | null> {
    try {
      const holders = await explorer?.topHolders(token);
      // It knows nobody yet when the token is new.
      return holders === undefined || holders.length === 0 ? null : holders;
    } catch (error) {
      log.warn({ err: error, token }, "the explorer did not name the holders of a token");
      return null;
    }
  }

  /** Adds up every transfer that the token ever reported. */
  async function replayHistory(token: Address): Promise<Holder[] | null> {
    const { number } = await blockTime(client, "latest");
    const balances: Balances = new Map();
    try {
      const count = await visitTransfers(token, await creationBlock(client, token, explorer), number, LONGEST_HISTORY, (transfer) => {
        applyTransfer(balances, transfer);
      });
      // A list that may lack a pool would mislead the issuer, so there is none then.
      if (count === null) throw new Error(`${token} has more than ${LONGEST_HISTORY} transfers and no explorer names its holders`);
    } catch (error) {
      if (error instanceof AzaraError && error.code === "RECONCILIATION_FAILED") return null;
      throw error;
    }
    const { ok } = await reconcile(client, token, balances, `0x${randomBytes(32).toString("hex")}`, number);
    if (!ok) return null;
    const largest = [...balances].sort(([, a], [, b]) => (a > b ? -1 : a < b ? 1 : 0)).slice(0, LARGEST_HOLDERS);
    return await Promise.all(
      largest.map(async ([address, balance]) => ({
        address, balance, name: null, isContract: (await client.getCode({ address })) !== undefined,
      })),
    );
  }
}

function isWorthShowing({ address, isContract }: Holder): boolean {
  return address !== ZERO_ADDRESS && (isContract || BURN_ADDRESSES.includes(address));
}

function describe({ address, balance, name }: Holder, supply: bigint): LargeContract {
  const share = supply === 0n ? 0n : (balance * 10_000n) / supply;
  return {
    address,
    name: name === null ? null : cleanText(name, 40),
    balance: String(balance),
    shareOfSupplyBps: share > 10_000n ? 10_000 : Number(share), // a token can say what it likes
    isBurn: BURN_ADDRESSES.includes(address),
  };
}

function refuse(measured: Measured, reason: PreflightReason): Measured {
  return { ...measured, reasons: [...new Set([...measured.reasons, reason])] };
}

/** What the token answered, or null when it is something else than the function returns. */
function decode(functionName: "totalSupply" | "balanceOf" | "decimals", data: Hex | null | undefined): bigint | null {
  if (data === null || data === undefined) return null;
  try {
    return BigInt(decodeFunctionResult({ abi: erc20Abi, functionName, data }));
  } catch {
    return null;
  }
}
