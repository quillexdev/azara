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
import { ask } from "@azara/chain/strangers";
import { cleanText, decodeNumber, readToken } from "@azara/chain/token";
import { tokens } from "@azara/db/schema";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Transfer } from "@azara/protocol";
import type { Asset, PreflightReason, PreflightResponse } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { decodeFunctionResult, encodeFunctionData, erc20Abi, parseAbi } from "viem";
import type { ApiContext } from "./context.ts";
import { createCache, createQueue, fromChain } from "./flow.ts";

const DAY = 86_400n;
/** docs/02 section 7: a token may use 60% of what one epoch can hold, so that it can grow. */
const MOST_PER_PERIOD = (MAX_TRANSFERS * 6) / 10;
/** A longer history would take minutes to read. */
const LONGEST_HISTORY = 100_000;
const LARGEST_HOLDERS = 20;
/** Of a token with a longer history, the balances of this many accounts are looked at. */
const MOST_ACTIVE = 300;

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
const LINE = { parallel: 2, longest: 20, each: 3 };
const CACHED_TOKENS = 1_000;

const QUESTIONS = ["token0", "token1", "name"] as const;
const selfDescriptionAbi = parseAbi([
  "function token0() view returns (address)", "function token1() view returns (address)", "function name() view returns (string)",
]);

type Projection = PreflightResponse["projections"][number];
type LargeContract = PreflightResponse["contracts"][number];
type Contracts = Pick<PreflightResponse, "contracts" | "contractsAmong">;
const NO_CONTRACTS: Contracts = { contracts: [], contractsAmong: "largest-holders" };

export type Measured = {
  /** Null when the address isn't an ERC-20 token. */
  token: Asset | null;
  /** Empty when the token can be used. */
  reasons: PreflightReason[];
  totalSupply: bigint | null;
  transfers24h: number | null;
  projections: Projection[];
  /** The first block of the last 24 hours. */
  dayStart: bigint;
  /** The accounts with the most transfers since then. */
  mostActive: Address[];
  /** The newest block that was looked at. */
  at: BlockTime;
};

/** `visitor` is who asks. Nobody can have more than a few tokens checked at the same time. */
export type Preflight = {
  /** What decides whether a policy may name the token. */
  measure(token: Address, visitor: string): Promise<Measured>;
  /** Also finds contracts that hold the token, and compares its balances with its transfers. */
  inspect(token: Address, visitor: string): Promise<Measured & Contracts>;
};

export function createPreflight({ config, db, strangers: client, explorer, log }: ApiContext): Preflight {
  const inTurn = createQueue(LINE);
  const dayStarts = createCache<bigint>({ size: 1, keepMs: () => 5 * MINUTE_MS });
  const measured = createCache<Measured>({
    size: CACHED_TOKENS,
    keepMs: ({ reasons }) => (reasons.length === 0 ? 10 * MINUTE_MS : MINUTE_MS / 2),
  });
  const held = createCache<Contracts | null>({ size: CACHED_TOKENS, keepMs: () => 10 * MINUTE_MS });

  async function measure(token: Address, visitor: string): Promise<Measured> {
    const [known] = await db.select({ status: tokens.status }).from(tokens).where(eq(tokens.address, token));
    const result = await fromChain(measured(token, () => inTurn(visitor, () => look(token))), ANSWER_WITHIN_MS);
    // What the indexer and the publisher learned from the whole history counts for more than one day.
    if (known?.status === "unreliable") return refuse(result, "BALANCES_DONT_RECONCILE");
    if (known?.status === "over_capacity") return refuse(result, "CAPACITY");
    return result;
  }

  return {
    measure,
    async inspect(token, visitor) {
      const startedAt = Date.now();
      const result = await measure(token, visitor);
      if (result.reasons.length > 0) return { ...result, ...NO_CONTRACTS };
      const work = held(token, () => inTurn(visitor, () => findContracts(token, result)));
      const found = await fromChain(work, Math.max(startedAt + ANSWER_WITHIN_MS - Date.now(), 1));
      return found === null ? { ...refuse(result, "BALANCES_DONT_RECONCILE"), ...NO_CONTRACTS } : { ...result, ...found };
    },
  };

  /** Asks the token about itself and counts what it did in the last 24 hours. */
  async function look(token: Address): Promise<Measured> {
    const at = await blockTime(client, "latest");
    const info = await readToken(client, token);
    const nothing = { token: info, reasons: [], totalSupply: null, transfers24h: null, projections: [], dayStart: at.number, mostActive: [], at };
    if (info === null) return refuse(nothing, "NOT_ERC20");

    const totalSupply = await client.readContract({ abi: erc20Abi, address: token, functionName: "totalSupply" });
    const described = { ...nothing, totalSupply };
    const dayStart = await dayStarts("day", () => firstBlockAtOrAfter(client, at.timestamp - DAY, { within: 600n }));
    const activity = new Map<Address, number>();
    const transfers24h = await visitTransfers(token, dayStart, at.number, MOST_PER_PERIOD, ({ from, to }) => {
      for (const account of [from, to]) activity.set(account, (activity.get(account) ?? 0) + 1);
    });
    if (transfers24h === null) return refuse(described, "CAPACITY");
    const mostActive = [...activity].sort(([, a], [, b]) => b - a).slice(0, MOST_ACTIVE).map(([account]) => account);
    const projections = config.allowedPeriods.map((period) => {
      const transfers = Number((BigInt(transfers24h) * period + DAY - 1n) / DAY);
      return { periodSeconds: Number(period), transfers, fits: transfers <= MOST_PER_PERIOD };
    });
    const result = { ...described, transfers24h, projections, dayStart, mostActive };
    return projections.some(({ fits }) => fits) ? result : refuse(result, "CAPACITY");
  }

  /** Goes through the transfers in these blocks and counts them. Stops with null once there are more than `most`. */
  async function visitTransfers(
    token: Address, fromBlock: bigint, toBlock: bigint, most: number, visit: (transfer: Transfer) => void,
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
          visit(transfer);
        }
        return count > most ? Promise.reject(tooMany) : Promise.resolve();
      });
    } catch (error) {
      if (error !== tooMany) throw error;
      return null;
    }
    return count;
  }

  /**
   * The contracts among the holders, or null when the token's transfers don't add up to its
   * balances. Reading the whole history shows both, so the explorer is only asked for names,
   * and for the holders of a token whose history is too long. The one of mainnet turns servers
   * away. Then the accounts that move the token have to do, and an active pool is one of them.
   */
  async function findContracts(token: Address, { totalSupply, transfers24h, dayStart, mostActive }: Measured): Promise<Contracts | null> {
    const asked = askExplorer(token); // it can take its time while the history is being read
    const history = await replayHistory(token, dayStart, LONGEST_HISTORY - (transfers24h ?? 0));
    if (history === "contradictory") return null;
    const named = await asked;
    const holders = history === "too long" && named !== null
      ? named
      : await lookAtLargest(token, history === "too long" ? await balancesOf(token, mostActive) : history, named ?? []);
    return {
      contracts: holders.filter(isWorthShowing).map((holder) => describe(holder, totalSupply ?? 0n)),
      contractsAmong: history === "too long" && named === null ? "active-accounts" : "largest-holders",
    };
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

  /**
   * Adds up every transfer that the token ever reported, and compares the result with what it says
   * now. Those since `dayStart` are counted already, so there may only be `mostBefore` before it.
   */
  async function replayHistory(token: Address, dayStart: bigint, mostBefore: number): Promise<Balances | "too long" | "contradictory"> {
    if (mostBefore < 0) return "too long";
    const balances: Balances = new Map();
    const apply = (transfer: Transfer) => { applyTransfer(balances, transfer); };
    const firstBlock = await creationBlock(client, token, explorer);
    if ((await visitTransfers(token, firstBlock, dayStart - 1n, mostBefore, apply)) === null) return "too long";
    const { number } = await blockTime(client, "latest");
    if ((await visitTransfers(token, dayStart, number, MOST_PER_PERIOD, apply)) === null) return "too long";
    const { ok } = await reconcile(client, token, balances, `0x${randomBytes(32).toString("hex")}`, number);
    return ok ? balances : "contradictory";
  }

  /** Asks the token. An account that it gives no answer for is left out. */
  async function balancesOf(token: Address, accounts: readonly Address[]): Promise<Balances> {
    const data = (account: Address) => encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] });
    const answers = await ask(client, accounts.map((account) => ({ to: token, data: data(account) })));
    return new Map(accounts.flatMap((account, i) => {
      const balance = decodeNumber(answers[i]);
      return balance === null || balance === 0n ? [] : [[account, balance] as const];
    }));
  }

  /** Finds out which of the largest holders are contracts, and what they are called. */
  async function lookAtLargest(token: Address, balances: Balances, named: readonly Holder[]): Promise<Holder[]> {
    const largest = [...balances].sort(([, a], [, b]) => (a > b ? -1 : a < b ? 1 : 0)).slice(0, LARGEST_HOLDERS);
    const contracts = new Set<Address>();
    // One at a time, because the signature of a contract wallet may be waiting for the same RPC.
    for (const [address] of largest) if (isContractCode(await client.getCode({ address }))) contracts.add(address);
    const names = await namesOf(token, [...contracts]);
    return largest.map(([address, balance]) => ({
      address, balance, isContract: contracts.has(address),
      name: named.find((holder) => holder.address === address)?.name ?? names.get(address) ?? null,
    }));
  }

  /** What contracts call themselves. A pool of two tokens names both of them, and often has no name. */
  async function namesOf(token: Address, contracts: readonly Address[]): Promise<Map<Address, string>> {
    const answers = await ask(client, contracts.flatMap((to) =>
      QUESTIONS.map((functionName) => ({ to, data: encodeFunctionData({ abi: selfDescriptionAbi, functionName }) }))));
    const names = new Map<Address, string>();
    contracts.forEach((contract, i) => {
      const [token0 = "", token1 = "", name = ""] = QUESTIONS.map((functionName, j) => read(functionName, answers[i * QUESTIONS.length + j]));
      const isPool = token0 !== "" && token1 !== "" && [token0, token1].some((side) => side.toLowerCase() === token);
      names.set(contract, isPool ? "Liquidity pool" : name);
    });
    return names;
  }
}

/** A person's wallet can borrow the code of a contract, see EIP-7702. It still belongs to that person. */
function isContractCode(code: Hex | undefined): boolean {
  return code !== undefined && !code.startsWith("0xef0100");
}

function isWorthShowing({ address, isContract }: Holder): boolean {
  return address !== ZERO_ADDRESS && (isContract || BURN_ADDRESSES.includes(address));
}

function describe({ address, balance, name }: Holder, supply: bigint): LargeContract {
  const share = supply === 0n ? 0n : (balance * 10_000n) / supply;
  return {
    address,
    name: cleanText(name ?? "", 40) || null,
    balance: String(balance),
    shareOfSupplyBps: share > 10_000n ? 10_000 : Number(share), // a token can say what it likes
    isBurn: BURN_ADDRESSES.includes(address),
  };
}

function refuse(measured: Measured, reason: PreflightReason): Measured {
  return { ...measured, reasons: [...new Set([...measured.reasons, reason])] };
}

/** What a contract said about itself. Empty when it has no such function. */
function read(functionName: (typeof QUESTIONS)[number], data: Hex | null | undefined): string {
  if (data === null || data === undefined) return "";
  try {
    return decodeFunctionResult({ abi: selfDescriptionAbi, functionName, data });
  } catch {
    return "";
  }
}
