// The first payout of production: a small one to three wallets of Azara, on the same way that
// every real payout takes. Rehearsal and staging practise it. See docs/12 section 7.
import { readDistributor } from "@azara/chain/distributor";
import type { EpochOnChain } from "@azara/chain/distributor";
import { formatAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { accountPayoutsResponse } from "@azara/protocol/api";
import { createApi } from "../acceptance/api.ts";
import { sorted } from "../acceptance/distributors.ts";
import { lowercase } from "../context.ts";
import { CANARY_VALUE, MEASURED, priceOf, readGasPrices } from "../gas.ts";
import type { Treasury } from "../treasury.ts";
import type { Ops } from "./context.ts";
import { createOwn, giveGas, isCreated, payIn } from "./distributors.ts";
import type { OwnDistributor } from "./distributors.ts";
import type { Pace } from "./pace.ts";
import { NeedsAgent } from "./steps.ts";
import { findStopped } from "./stopped.ts";
import type { Tools } from "./tools.ts";
import { until } from "./until.ts";
import type { Waiting } from "./until.ts";

const WALLETS = 3;
/** Far more than a claim uses, because a wallet has to show several times the fee. */
const CLAIM_GAS = 2_000_000n;
const SETTLED_WITHIN_MS = 2 * 60_000;
const ETH_DECIMALS = 18;
/** Each distributor costs CANARY_VALUE again. What goes wrong twice in production needs somebody who looks at it. */
const MOST_IN_PRODUCTION = 2;
/** The outbox wants to see 2.6 times the price of a creation. What that leaves over pays for the small transactions after it. */
const CREATION_MARGIN = 3n;
const RAN_OUT = "The time for claims ran out before everything was claimed.";

export type Canary = {
  distributor: Address;
  epoch: bigint;
  root: Hex;
  total: bigint;
  /** How many of the payouts were claimed through the website. Anybody can claim for anybody. */
  claimedOnSite: number;
  transactions: Hex[];
};

export type CanaryOptions = {
  tools: Pick<Tools, "claimOnSite" | "recomputeOnSite">;
  pace: Pick<Pace, "canary" | "pollMs">;
  /** Gets a sentence for /launch, and every transaction so far. */
  note: (message: string, transactions: Hex[]) => Promise<void>;
  signal: AbortSignal;
};

/**
 * Creates and funds a distributor, waits until its epoch opens on its own, claims all of it
 * through the website, and lets the website compute it again. A process that starts this again
 * goes on with the same distributor. Only when the time for claims ran out in the middle does
 * another one take its place, because what is left is too little for one more epoch. Production
 * does that once at most.
 *
 * Everybody can see this happen. Somebody may pay in as well, claim for one of the wallets, or make
 * the attester stop an epoch by slipping in ether right before it. None of that may end the launch.
 */
export async function payFirstEpoch(ops: Ops, { tools, pace, note, signal }: CanaryOptions): Promise<Canary> {
  const { config, client, commit, env, log } = ops;
  const { canary: timing, pollMs } = pace;
  const isProduction = config.appEnv === "production";
  // Production does this once and for all. Elsewhere, every version practises it.
  const first = isProduction ? "canary" : `canary:${commit.slice(0, 7)}`;
  const nameOf = (round: number) => (round === 1 ? first : `${first}:${round}`);
  const accounts = sorted(ops.wallets.slice(-WALLETS), ({ address }) => lowercase(address));
  const policy: Policy = {
    version: "azara-policy-1", chainId: String(config.chainId), asset: ZERO_ADDRESS, periodSeconds: String(timing.period),
    // A few wei of somebody else don't get an epoch of their own that way.
    minPool: String(CANARY_VALUE), minAmount: "0",
    mode: "fixed-split", shares: accounts.map(({ address }) => ({ account: lowercase(address), share: "1" })),
  };
  const transactions: Hex[] = [];
  const waiting = { note: (message: string) => note(message, transactions), signal, everyMs: pollMs, limitMs: timing.patience * 1_000 };

  /** The newest one that has a distributor. The outbox knows its name, also after a restart. */
  const newestRound = () => ops.withTreasury(signal, async ({ treasury }) => {
    let round = 1;
    while (await isCreated(treasury, nameOf(round + 1))) round++;
    return round;
  });
  /** Creates and pays the distributor of a round, or finds what an earlier process has done of that. */
  const begin = (round: number) => ops.withTreasury(signal, async ({ treasury }) => {
    const name = nameOf(round);
    if (round > 1 && !(await isCreated(treasury, name))) await requireMoney(ops, treasury);
    const created = await createOwn(ops, treasury, { name, policy, timing, signal });
    const paid = await payIn(treasury, name, created.address, CANARY_VALUE);
    for (const { address } of accounts) await giveGas(ops, treasury, lowercase(address), CLAIM_GAS);
    transactions.push(created.hash, paid);
    return created;
  });
  const openEpoch = async (): Promise<OwnDistributor & { epoch: EpochOnChain }> => {
    for (let round = await newestRound(); ; round++) {
      const own = await begin(round);
      const { epoch, missing } = await awaitEpoch(ops, own.address, waiting);
      if (missing === 0n) return { ...own, epoch };
      if (isProduction && round >= MOST_IN_PRODUCTION) {
        const payment = `${formatAmount(missing, ETH_DECIMALS)} ETH into ${own.address}`;
        throw new NeedsAgent(`${RAN_OUT} This was the second distributor, and no third one follows. After a payment of ${payment}, another epoch opens there.`);
      }
      await waiting.note(`${RAN_OUT} It starts again with another distributor.`);
    }
  };

  const { address: distributor, hash: creation, epoch } = await openEpoch();
  const read = { abi: distributorAbi, address: distributor } as const;
  if (epoch.total < CANARY_VALUE) throw new NeedsAgent(`Epoch ${epoch.id} of ${distributor} pays out ${epoch.total} wei, and should pay at least ${CANARY_VALUE}.`);

  const site = { url: env.WEB_URL, secret: env.SITE_PREVIEW_SECRET, log, signal };
  const api = createApi({ url: env.PUBLIC_API_URL, pollMs, signal });
  for (const [i, account] of accounts.entries()) {
    const address = lowercase(account.address);
    const hasClaimed = () => client.readContract({ ...read, functionName: "hasClaimed", args: [epoch.id, address] });
    if (await hasClaimed()) continue;
    await note(`Claiming payout ${i + 1} of ${accounts.length} through the website.`, transactions);
    try {
      await api.until(`/v1/accounts/${address}/payouts?status=claimable`, accountPayoutsResponse, `${address} can claim`, ({ items }) =>
        items.some((payout) => payout.distributor === distributor && payout.epochId === Number(epoch.id)));
      transactions.push(await tools.claimOnSite(site, { account, chainId: config.chainId, client }, distributor));
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NeedsAgent || !(await hasClaimed())) throw error; // otherwise somebody else was faster
    }
  }
  const { blockNumber: fromBlock } = await client.getTransactionReceipt({ hash: creation });
  const claims = await until(async () => {
    const found = await client.getContractEvents({ ...read, eventName: "Claimed", args: { epochId: epoch.id }, fromBlock, strict: true });
    return found.length === accounts.length ? found : "Waiting until the chain shows all three claims.";
  }, { ...waiting, limitMs: SETTLED_WITHIN_MS });
  // These wallets send nothing but the claims that the website asks them for.
  const senders = await Promise.all(claims.map(async ({ transactionHash: hash }) => lowercase((await client.getTransaction({ hash })).from)));
  const claimedOnSite = claims.filter(({ args }, i) => senders[i] === lowercase(args.account)).length;

  await note("Computing the first epoch again in a browser.", transactions);
  await tools.recomputeOnSite(site, distributor, epoch.id);
  return { distributor, epoch: epoch.id, root: epoch.root, total: epoch.total, claimedOnSite, transactions };
}

/** What the Treasury has to hold for one distributor, its payment and the claims. */
export async function costOfCanary({ client }: Pick<Ops, "client">): Promise<bigint> {
  const prices = await readGasPrices(client);
  return CANARY_VALUE + CREATION_MARGIN * priceOf(MEASURED.createDistributor, prices) + BigInt(WALLETS) * CLAIM_GAS * prices.price;
}

/** Another distributor costs everything once more. Without all of it, there would be one that can never pay out. */
async function requireMoney(ops: Ops, { address }: Treasury): Promise<void> {
  const missing = (await costOfCanary(ops)) - (await ops.client.getBalance({ address }));
  if (missing > 0n) throw new NeedsAgent(`${RAN_OUT} The Treasury needs ${formatAmount(missing, ETH_DECIMALS)} ETH more for another distributor.`);
}

type Found = {
  epoch: EpochOnChain;
  /** What the distributor lacks for one more epoch, when the time for claims of this one ran out. Otherwise 0. */
  missing: bigint;
};

/** Waits until the wallets can claim from an epoch or have claimed all of it, or until that can't happen here any more. */
async function awaitEpoch({ client, db }: Ops, distributor: Address, waiting: Waiting): Promise<Found> {
  return await until(async () => {
    // All of it comes from one block. A server that is behind would miss claims, and that would look as if the time had run out.
    const blockNumber = await client.getBlockNumber();
    const { last } = await readDistributor(client, distributor, blockNumber);
    if (last === null) return "The publisher is computing the first epoch.";
    switch (last.status) {
      case "Open":
        return { epoch: last, missing: 0n };
      case "Proposed":
        return "The attester is checking the first epoch.";
      case "Review":
        return "The first epoch is in review. After that, its payouts are claimed through the website.";
      case "Cancelled": {
        const stopped = (await findStopped(db, [distributor])).find(({ id }) => BigInt(id) === last.id);
        if (stopped !== undefined) throw new NeedsAgent(`Epoch ${last.id} of ${distributor} was cancelled by its ${stopped.by}.`);
        return "The first epoch was stopped, and the publisher proposes the next one.";
      }
      case "Ended":
      case "Closed": {
        const { claimed } = await client.readContract({ abi: distributorAbi, address: distributor, functionName: "epoch", args: [last.id], blockNumber });
        // An earlier process may have claimed everything long ago.
        if (claimed === last.total) return { epoch: last, missing: 0n };
        // Nobody can claim any more, so all that is there goes into the next pool. The publisher waits while that is too little.
        const left = await client.getBalance({ address: distributor, blockNumber });
        if (left < CANARY_VALUE) return { epoch: last, missing: CANARY_VALUE - left };
        break;
      }
      default:
        // Nobody attested it in time, so none of its money is gone.
        break;
    }
    return `Epoch ${last.id} is over, and the next one has not opened yet.`;
  }, waiting);
}
