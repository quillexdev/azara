// Compares balances computed from events with what the token itself reports. It finds
// tokens that change balances without an event, and logs that an RPC left out.
import { AzaraError, hexToBytes, keccak256Hex } from "@azara/protocol";
import type { Address, Hex, HoldersLedgerInput, Transfer } from "@azara/protocol";
import { encodeFunctionData, erc20Abi } from "viem";
import type { PublicClient } from "viem";
import { applyTransfer } from "./balances.ts";
import type { Balances, TransferStore } from "./balances.ts";
import { blockTime } from "./blocks.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";
import { isFaultOfContract } from "./rpc-errors.ts";
import { askTogether } from "./strangers.ts";
import { decodeNumber } from "./token.ts";

const LARGEST = 200;
const RANDOM = 100;

export type ReconcileReport = {
  ok: boolean;
  /** Accounts whose balance was compared, besides the total supply. */
  checked: number;
  /** What differs, in plain words. Empty when everything matches. */
  differences: string[];
};

/** The largest holders and some random ones. The same seed always picks the same accounts. */
export function pickAccounts(balances: Balances, seed: Hex): Address[] {
  const bySize = [...balances].sort(([a, x], [b, y]) => (x === y ? (a < b ? -1 : 1) : x > y ? -1 : 1));
  const picked = bySize.slice(0, LARGEST).map(([account]) => account);
  const rest = bySize.slice(LARGEST).map(([account]) => account).sort();
  for (let i = 0; i < RANDOM && rest.length > 0; i++) {
    const roll = BigInt(keccak256Hex(hexToBytes(`${seed}${i.toString(16).padStart(64, "0")}`)));
    const [account] = rest.splice(Number(roll % BigInt(rest.length)), 1);
    if (account !== undefined) picked.push(account);
  }
  return picked;
}

/** Null stands for a question that the token refused to answer. */
type Reported = { supply: bigint | null; balances: readonly (bigint | null)[] };

/** Asks in one request, because the state of the block may be gone soon. Fails only when the RPC does. */
async function readBalances(client: PublicClient, token: Address, accounts: readonly Address[], blockNumber: bigint): Promise<Reported> {
  const questions = [
    encodeFunctionData({ abi: erc20Abi, functionName: "totalSupply" }),
    ...accounts.map((account) => encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] })),
  ];
  const answers = await askTogether(client, questions.map((data) => ({ to: token, data })), blockNumber).catch((error: unknown) => {
    if (isFaultOfContract(error)) return []; // it used up the gas of the whole request
    throw error;
  });
  return { supply: decodeNumber(answers[0]), balances: accounts.map((_, i) => decodeNumber(answers[i + 1])) };
}

function compare(expected: Balances, accounts: readonly Address[], { supply, balances }: Reported): ReconcileReport {
  const differences: string[] = [];
  const impossible = [...expected].find(([, balance]) => balance < 0n);
  if (impossible !== undefined) differences.push(`${impossible[0]} has sent more than its transfers ever gave it`);
  const sum = [...expected.values()].reduce((total, balance) => total + balance, 0n);
  if (supply === null) differences.push("the token does not say what its total supply is");
  else if (sum !== supply) differences.push(`all balances add up to ${sum}, the total supply is ${supply}`);
  accounts.forEach((account, i) => {
    const computed = expected.get(account) ?? 0n;
    const reported = balances[i] ?? null;
    if (reported === null) differences.push(`the token does not say what ${account} has`);
    else if (reported !== computed) differences.push(`${account} has ${reported}, its transfers add up to ${computed}`);
  });
  return { ok: differences.length === 0, checked: accounts.length, differences };
}

/** `expected` are the balances after every transfer up to and including `blockNumber`. */
export async function reconcile(
  client: PublicClient,
  token: Address,
  expected: Balances,
  seed: Hex,
  blockNumber: bigint,
): Promise<ReconcileReport> {
  const accounts = pickAccounts(expected, seed);
  return compare(expected, accounts, await readBalances(client, token, accounts, blockNumber));
}

/** `signal` stops it between two requests. */
export type ReconcileContext = { client: PublicClient; store: TransferStore; signal?: AbortSignal };

/**
 * Checks the balances at the end of a ledger's window. A public RPC keeps the state of a
 * block for as little as 13 seconds, so the newest block is compared instead. Its balances
 * are read first. After that, adding the transfers up to it may take as long as it needs:
 * most of them are in the store, and only the last ones come from the RPC.
 */
export async function reconcileLedger(context: ReconcileContext, input: HoldersLedgerInput, seed: Hex): Promise<ReconcileReport> {
  const { client, store, signal } = context;
  const { token, opening, transfers, endBlock } = input;
  const balances: Balances = new Map(opening.map(({ account, balance }) => [account, balance]));
  const apply = (some: readonly Transfer[]) => {
    for (const transfer of some) applyTransfer(balances, transfer);
  };
  apply(transfers);
  const accounts = pickAccounts(balances, seed);
  const { number } = await blockTime(client, "latest");
  if (number < endBlock - 1n) throw new AzaraError("BLOCK_NOT_FOUND", `the RPC is at block ${number}, before the end of the period`);
  const reported = await readBalances(client, token, accounts, number);
  const next = await store.read(async (view) => {
    const stored = await view.stored(token);
    if (stored === null || stored.from > endBlock || stored.next <= endBlock) return endBlock;
    const end = stored.next <= number ? stored.next : number + 1n;
    for await (const batch of view.transfers(token, endBlock, end)) {
      signal?.throwIfAborted();
      apply(batch);
    }
    return end;
  });
  const query = { address: token, topics: transferTopics(), fromBlock: next, toBlock: number, ...(signal === undefined ? {} : { signal }) };
  await readLogs(client, query, (logs) => {
    apply(logs.map(parseTransfer).filter((transfer) => transfer !== null));
    return Promise.resolve();
  });
  return compare(balances, accounts, reported);
}
