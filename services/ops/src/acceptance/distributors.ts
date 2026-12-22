// What scenarios do with distributors again and again: publish rules, create, pay in, wait for an
// epoch, and claim.
import { safeBlock } from "@azara/chain/blocks";
import { maxPoolOf } from "@azara/chain/config";
import type { EpochOnChain } from "@azara/chain/distributor";
import { revertName } from "@azara/chain/tx";
import { hashPolicy, lowestMinAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, FixedPolicy, Hex, HoldersPolicy, Policy } from "@azara/protocol";
import { distributorAbi, factoryAbi } from "@azara/protocol/abi";
import { payoutsResponse, policyCreatedResponse, proofResponse } from "@azara/protocol/api";
import type { PayoutsResponse } from "@azara/protocol/api";
import { pause } from "@azara/shared";
import { encodeFunctionData, erc20Abi, parseAbi, parseEventLogs, toHex } from "viem";
import type { TransactionReceipt } from "viem";
import { lowercase } from "../context.ts";
import { mustEqual, present } from "./check.ts";
import type { Notes } from "./runner.ts";
import { patiently, readNow } from "./wallets.ts";
import type { Call, Wallet } from "./wallets.ts";
import type { World } from "./world.ts";

/** A millionth of an ETH. It doesn't divide evenly, so that something is always left over. */
export const POOL = 1_000_000_000_007n;
/** What the holders of a token share. Each of 25 gets more than the smallest payout that they may have. */
export const HOLDER_POOL = 300n * POOL;
/** Far more than what rounding leaves over, and far less than a pool. */
export const MIN_POOL = POOL / 1_000n;
export const HOUR = 3_600n;

export const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);
const [claimedEvent] = parseAbi(["event Claimed(uint256 indexed epochId, address indexed account, address to, uint256 amount)"]);
export const NOBODY: Address = "0x000000000000000000000000000000000000dead";

/** In the order that a policy needs. */
export const sorted = <T>(items: readonly T[], key: (item: T) => string): T[] => [...items].sort((a, b) => (key(a) < key(b) ? -1 : 1));

type Common = { asset?: Address; minPool?: bigint; minAmount?: bigint };

const commonRules = ({ config, period }: World, { asset = ZERO_ADDRESS, minPool = MIN_POOL, minAmount = 0n }: Common) => ({
  version: "azara-policy-1" as const, chainId: String(config.chainId), asset, periodSeconds: String(period), minPool: String(minPool), minAmount: String(minAmount),
});

export function fixedRules(world: World, shares: readonly { account: Address; share: bigint }[], common: Common = {}): FixedPolicy {
  return {
    ...commonRules(world, common), mode: "fixed-split",
    shares: sorted(shares, ({ account }) => account).map(({ account, share }) => ({ account, share: String(share) })),
  };
}

/** Holders have to accept that very small payouts are left out, see D-53. */
export function holderRules(world: World, token: Address, exclude: readonly Address[], common: Common = {}): HoldersPolicy {
  const minAmount = lowestMinAmount(maxPoolOf(world.config, common.asset ?? ZERO_ADDRESS));
  return { ...commonRules(world, { minAmount, ...common }), mode: "holders-twab", token, exclude: sorted(exclude, (address) => address) };
}

/** What everybody gets from fixed shares, by the formula in docs/04 and not by an engine. */
export function splitPool(pool: bigint, { shares }: FixedPolicy): Map<Address, bigint> {
  const all = shares.reduce((sum, { share }) => sum + BigInt(share), 0n);
  return new Map(shares.map(({ account, share }) => [account, (pool * BigInt(share)) / all]));
}

/** Hands in the rules, as the website does before it asks for a transaction. */
export async function publishRules({ api }: World, policy: Policy): Promise<Hex> {
  const { policyHash } = await api.post("/v1/policies", policy, policyCreatedResponse);
  mustEqual("the hash of the rules", policyHash, hashPolicy(policy));
  return policyHash;
}

/**
 * When a distributor has to start, so that its first period is over as soon as it exists and has
 * money. The safe block decides when that is, and it is behind the clock.
 */
export async function startSoon({ client, config, pace, period }: World): Promise<bigint> {
  return (await safeBlock(client, config.safeMode)).timestamp + pace.headStart - period;
}

export type NewDistributor = {
  issuer: Wallet;
  policyHash: Hex;
  startAt: bigint;
  asset?: Address;
  reviewPeriod?: bigint;
  claimWindow?: bigint;
  /** Also creates a splitter that passes this share, in hundredths of a percent, on. */
  splitter?: { beneficiary: Address; shareBps: number };
};

export type NewContracts = {
  address: Address;
  splitter: Address | null;
  receipt: TransactionReceipt;
  /** What the transaction asked for. */
  terms: { owner: Address; asset: Address; reviewPeriod: bigint; claimWindow: bigint; startAt: bigint; policyHash: Hex };
};

export async function createDistributor(world: World, notes: Notes, options: NewDistributor): Promise<NewContracts> {
  const { config, limits, created } = world;
  const { issuer, policyHash, startAt, asset = ZERO_ADDRESS, reviewPeriod = limits.minReviewPeriod, claimWindow = HOUR, splitter } = options;
  const terms = { owner: issuer.address, asset, reviewPeriod, claimWindow, startAt, policyHash };
  const params = { ...terms, salt: toHex(crypto.getRandomValues(new Uint8Array(32))) };
  const data = splitter === undefined
    ? encodeFunctionData({ abi: factoryAbi, functionName: "createDistributor", args: [params] })
    : encodeFunctionData({ abi: factoryAbi, functionName: "createDistributorWithSplitter", args: [params, splitter.beneficiary, splitter.shareBps] });
  const receipt = await issuer.send({ to: config.factory, data });
  notes.transaction(receipt.transactionHash);
  const [made] = parseEventLogs({ abi: factoryAbi, eventName: "DistributorCreated", logs: receipt.logs });
  const [split] = parseEventLogs({ abi: factoryAbi, eventName: "SplitterCreated", logs: receipt.logs });
  const address = lowercase(present(made, "the factory announced no distributor").args.distributor);
  created.add(address);
  notes.evidence({ distributor: address });
  return { address, splitter: split === undefined ? null : lowercase(split.args.splitter), receipt, terms };
}

/** Sends money to a contract, as anybody would. */
export async function payIn(notes: Notes, from: Wallet, to: Address, value: bigint): Promise<TransactionReceipt> {
  const receipt = await from.send({ to, value });
  notes.transaction(receipt.transactionHash);
  return receipt;
}

/** Makes test dollars and sends them to a contract. */
export async function payInTokens({ minter }: World, notes: Notes, token: Address, to: Address, amount: bigint): Promise<void> {
  await minter.send({ to: token, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [minter.address, amount] }) });
  const { transactionHash } = await minter.send({ to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] }) });
  notes.transaction(transactionHash);
}

/** A distributor that has money, and whose first epoch comes without further help. */
export async function startPaying(
  world: World, notes: Notes, policyHash: Hex, change: Partial<NewDistributor> & { pool?: bigint } = {},
): Promise<{ address: Address; issuer: Wallet; startAt: bigint }> {
  const { pool = POOL, issuer = world.nextIssuer(), ...options } = change;
  const startAt = options.startAt ?? (await startSoon(world));
  const { address } = await createDistributor(world, notes, { ...options, issuer, policyHash, startAt });
  if (options.asset === undefined) await payIn(notes, issuer, address, pool);
  else await payInTokens(world, notes, options.asset, address, pool);
  return { address, issuer, startAt };
}

/** Waits until the safe block has passed a time. Returns what the newest block says then. */
export async function untilSafe({ client, config, pace, signal }: World, time: bigint): Promise<bigint> {
  const deadline = Date.now() + 1_000 * pace.patienceSeconds;
  for (;;) {
    const safe = await patiently(signal, () => safeBlock(client, config.safeMode));
    if (safe.timestamp >= time) return (await patiently(signal, () => client.getBlock())).timestamp;
    if (Date.now() > deadline) throw new Error(`the safe block is still at ${safe.timestamp}, and never reached ${time}`);
    await pause(pace.chainMs, signal);
  }
}

/** Gives every service the time to do something that it should not do. */
export async function stayQuiet({ client, pace, watch }: World): Promise<void> {
  await watch.untilTime((await client.getBlock()).timestamp + pace.quiet);
}

/** How many epochs a distributor has had so far. */
export function countEpochs({ client, link }: World, address: Address): Promise<bigint> {
  return readNow(link, (blockNumber) => client.readContract({ abi: distributorAbi, address, functionName: "epochCount", blockNumber }));
}

/** Waits until everybody can claim from this epoch. */
export function untilOpen({ watch }: World, distributor: Address, id = 1n): Promise<EpochOnChain> {
  return watch.until(distributor, `epoch ${id} opens`, ({ last }) => {
    if (last !== null && last.id >= id && last.status === "Cancelled") throw new Error(`epoch ${last.id} of ${distributor} was cancelled`);
    return last?.id === id && last.status === "Open" && last;
  });
}

/** Waits until an epoch was proposed, whatever happened to it since. */
export function untilProposed({ watch }: World, distributor: Address, id = 1n): Promise<EpochOnChain> {
  return watch.until(distributor, `epoch ${id} is proposed`, ({ last }) => last?.id === id && last);
}

/** Every payout of an epoch, as the API tells it. */
export async function readPayouts({ api }: Pick<World, "api">, distributor: Address, id: bigint): Promise<PayoutsResponse["items"]> {
  const items: PayoutsResponse["items"] = [];
  let cursor = "";
  do {
    const page = await api.get(`/v1/distributors/${distributor}/epochs/${id}/payouts?limit=100${cursor}`, payoutsResponse);
    items.push(...page.items);
    cursor = page.nextCursor === null ? "" : `&cursor=${encodeURIComponent(page.nextCursor)}`;
  } while (cursor !== "");
  return items;
}

/** Everything that a claim needs, with the proof from the API. */
export async function prepareClaim(
  { api }: Pick<World, "api">, distributor: Address, id: bigint, account: Address,
): Promise<{ amount: bigint; proof: Hex[]; call: Call & { data: Hex } }> {
  const path = `/v1/distributors/${distributor}/epochs/${id}/proof/${account}`;
  const answer = await api.until(path, proofResponse, `${account} has a payout`, (found) => found);
  const amount = BigInt(answer.amount);
  const data = encodeFunctionData({ abi: distributorAbi, functionName: "claim", args: [id, account, amount, answer.proof] });
  return { amount, proof: answer.proof, call: { to: distributor, data } };
}

type Reads = Pick<World, "client" | "signal">;

/**
 * By how much a transaction has changed what an account holds. Balances are only known at the end of
 * a block, and other scenarios use the same accounts, so everything else in the block is taken out.
 */
export async function gained(world: Reads, account: Address, receipt: TransactionReceipt, token?: Address): Promise<bigint> {
  const { client, signal } = world;
  const { blockNumber } = receipt;
  const balanceAt = (block: bigint) =>
    patiently(signal, () =>
      token === undefined
        ? client.getBalance({ address: account, blockNumber: block })
        : client.readContract({ abi: erc20Abi, address: token, functionName: "balanceOf", args: [account], blockNumber: block }),
    );
  const [before, after] = await Promise.all([balanceAt(blockNumber - 1n), balanceAt(blockNumber)]);
  return after - before - (token === undefined ? await otherEther(world, account, receipt) : await otherTokens(world, account, receipt, token));
}

/** What an account paid for its own transactions in the block, and what other epochs paid to it. */
async function otherEther({ client, signal }: Reads, account: Address, { blockNumber, transactionHash }: TransactionReceipt): Promise<bigint> {
  const { transactions } = await patiently(signal, () => client.getBlock({ blockNumber, includeTransactions: true }));
  const spent = await Promise.all(transactions.filter(({ from }) => lowercase(from) === account).map(async ({ hash, value }) => {
    const { gasUsed, effectiveGasPrice, status } = await patiently(signal, () => client.getTransactionReceipt({ hash }));
    return gasUsed * effectiveGasPrice + (status === "success" ? value : 0n);
  }));
  const claims = await patiently(signal, () => client.getLogs({ event: claimedEvent, fromBlock: blockNumber, toBlock: blockNumber, strict: true }));
  const others = claims.filter((log) => log.transactionHash !== transactionHash && lowercase(log.args.to) === account);
  const paid = await Promise.all(others.map(async ({ address, args }) => {
    const asset = await patiently(signal, () => client.readContract({ abi: distributorAbi, address, functionName: "asset" }));
    return asset === ZERO_ADDRESS ? args.amount : 0n;
  }));
  const sum = (amounts: readonly bigint[]) => amounts.reduce((total, amount) => total + amount, 0n);
  return sum(paid) - sum(spent);
}

async function otherTokens(
  { client, signal }: Reads, account: Address, { blockNumber, transactionHash }: TransactionReceipt, token: Address,
): Promise<bigint> {
  const [event] = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
  const logs = await patiently(signal, () => client.getLogs({ address: token, event, fromBlock: blockNumber, toBlock: blockNumber, strict: true }));
  return logs.filter((log) => log.transactionHash !== transactionHash).reduce((sum, { args: { from, to, value } }) =>
    sum + (lowercase(to) === account ? value : 0n) - (lowercase(from) === account ? value : 0n), 0n);
}

/** Shows that a contract refuses a call for exactly this reason. Nothing is sent. */
export async function mustRefuse({ client, link }: Pick<World, "client" | "link">, from: Address, { to, data = "0x" }: Call, reason: string): Promise<void> {
  const answer = await readNow(link, (blockNumber) => client.call({ account: from, to, data, blockNumber, batch: false })).then(
    () => "no error", (error: unknown) => revertName(error) ?? String(error),
  );
  mustEqual("what the contract says", answer, reason);
}
