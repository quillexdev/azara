// Compares balances computed from events with what the token itself reports. It finds
// tokens that change balances without an event, and logs that an RPC left out.
import { hexToBytes, keccak256Hex } from "@azara/protocol";
import type { Address, Hex, HoldersLedgerInput } from "@azara/protocol";
import { erc20Abi } from "viem";
import type { PublicClient } from "viem";
import { applyTransfer } from "./balances.ts";
import type { Balances } from "./balances.ts";
import { blockTime } from "./blocks.ts";
import { parseTransfer, readLogs, transferTopics } from "./logs.ts";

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

type Reported = { supply: bigint; balances: readonly bigint[] };

async function readBalances(client: PublicClient, token: Address, accounts: readonly Address[], blockNumber: bigint): Promise<Reported> {
  const read = { abi: erc20Abi, address: token, blockNumber } as const;
  const [supply, balances] = await Promise.all([
    client.readContract({ ...read, functionName: "totalSupply" }),
    client.multicall({
      allowFailure: false,
      batchSize: 0, // in one request, because the state of the block may be gone soon
      blockNumber,
      contracts: accounts.map((account) => ({ ...read, functionName: "balanceOf", args: [account] }) as const),
    }),
  ]);
  return { supply, balances };
}

function compare(expected: Balances, accounts: readonly Address[], { supply, balances }: Reported): ReconcileReport {
  const differences: string[] = [];
  const impossible = [...expected].find(([, balance]) => balance < 0n);
  if (impossible !== undefined) differences.push(`${impossible[0]} has sent more than its transfers ever gave it`);
  const sum = [...expected.values()].reduce((total, balance) => total + balance, 0n);
  if (sum !== supply) differences.push(`all balances add up to ${sum}, the total supply is ${supply}`);
  accounts.forEach((account, i) => {
    const computed = expected.get(account) ?? 0n;
    const reported = balances[i];
    if (reported !== computed) differences.push(`${account} has ${reported}, its transfers add up to ${computed}`);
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

/**
 * Checks the balances at the end of a ledger's window. A public RPC keeps the state of a
 * block for as little as 13 seconds, so the newest block is compared instead. Its balances
 * are read first. After that, reading the transfers up to it may take as long as it needs.
 */
export async function reconcileLedger(client: PublicClient, input: HoldersLedgerInput, seed: Hex): Promise<ReconcileReport> {
  const balances: Balances = new Map(input.opening.map(({ account, balance }) => [account, balance]));
  for (const transfer of input.transfers) applyTransfer(balances, transfer);
  const accounts = pickAccounts(balances, seed);
  const { number } = await blockTime(client, "latest");
  const reported = await readBalances(client, input.token, accounts, number);
  await readLogs(client, { address: input.token, topics: transferTopics(), fromBlock: input.endBlock, toBlock: number }, (logs) => {
    for (const log of logs) {
      const transfer = parseTransfer(log);
      if (transfer !== null) applyTransfer(balances, transfer);
    }
    return Promise.resolve();
  });
  return compare(balances, accounts, reported);
}
