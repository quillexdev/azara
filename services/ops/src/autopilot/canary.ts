// The first payout of production: a small one to three wallets of Azara, on the same way that
// every real payout takes. Rehearsal and staging practise it. See docs/12 section 7.
import { readDistributor } from "@azara/chain/distributor";
import type { EpochOnChain } from "@azara/chain/distributor";
import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { accountPayoutsResponse } from "@azara/protocol/api";
import { createApi } from "../acceptance/api.ts";
import { sorted } from "../acceptance/distributors.ts";
import { lowercase } from "../context.ts";
import { CANARY_VALUE } from "../gas.ts";
import type { Ops } from "./context.ts";
import { createOwn, giveGas, payIn, publishPolicy } from "./distributors.ts";
import type { Pace } from "./pace.ts";
import { NeedsAgent } from "./steps.ts";
import type { Tools } from "./tools.ts";
import { until } from "./until.ts";

const WALLETS = 3;
/** Far more than a claim uses, because a wallet has to show several times the fee. */
const CLAIM_GAS = 2_000_000n;
const SETTLED_WITHIN_MS = 2 * 60_000;

export type Canary = { distributor: Address; epoch: bigint; root: Hex; total: bigint; transactions: Hex[] };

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
 * goes on with the same distributor.
 */
export async function payFirstEpoch(ops: Ops, { tools, pace, note, signal }: CanaryOptions): Promise<Canary> {
  const { config, client, commit, env, log } = ops;
  const { canary: timing, pollMs } = pace;
  // Production does this once and for all. Elsewhere, every version practises it.
  const name = config.appEnv === "production" ? "canary" : `canary:${commit.slice(0, 7)}`;
  const accounts = sorted(ops.wallets.slice(-WALLETS), ({ address }) => lowercase(address));
  const policy: Policy = {
    version: "azara-policy-1", chainId: String(config.chainId), asset: ZERO_ADDRESS, periodSeconds: String(timing.period),
    minPool: "1", minAmount: "0", mode: "fixed-split", shares: accounts.map(({ address }) => ({ account: lowercase(address), share: "1" })),
  };
  await publishPolicy(ops, policy, signal);
  const { distributor, transactions } = await ops.withTreasury(signal, async (context) => {
    const created = await createOwn(context, { name, policy, timing });
    const paid = await payIn(context, name, created.address, CANARY_VALUE);
    for (const { address } of accounts) await giveGas(context, lowercase(address), CLAIM_GAS);
    return { distributor: created.address, transactions: [created.hash, paid] };
  });

  const waiting = { note: (message: string) => note(message, transactions), signal, everyMs: pollMs, limitMs: timing.patience * 1_000 };
  const read = { abi: distributorAbi, address: distributor } as const;
  const isSettled = async ({ id, total }: EpochOnChain) => (await client.readContract({ ...read, functionName: "epoch", args: [id] })).claimed === total;
  const epoch = await until(async () => {
    const { last } = await readDistributor(client, distributor, await client.getBlockNumber());
    if (last === null) return "The publisher is computing the first epoch.";
    switch (last.status) {
      case "Open":
        return last;
      case "Proposed":
        return "The attester is checking the first epoch.";
      case "Review":
        return "The first epoch is in review. After that, its payouts are claimed through the website.";
      case "Cancelled":
        throw new NeedsAgent(`Epoch ${last.id} of ${distributor} was cancelled.`);
      default:
        // An earlier process may have claimed everything long ago.
        return (await isSettled(last)) ? last : `Epoch ${last.id} is over, and the next one has not opened yet.`;
    }
  }, waiting);
  if (epoch.total !== CANARY_VALUE) throw new NeedsAgent(`Epoch ${epoch.id} of ${distributor} pays out ${epoch.total} wei, not ${CANARY_VALUE}.`);

  const site = { url: env.WEB_URL, secret: env.SITE_PREVIEW_SECRET, log, signal };
  const api = createApi({ url: env.PUBLIC_API_URL, pollMs, signal });
  for (const [i, account] of accounts.entries()) {
    const address = lowercase(account.address);
    if (await client.readContract({ ...read, functionName: "hasClaimed", args: [epoch.id, address] })) continue;
    await note(`Claiming payout ${i + 1} of ${accounts.length} through the website.`, transactions);
    await api.until(`/v1/accounts/${address}/payouts?status=claimable`, accountPayoutsResponse, `${address} can claim`, ({ items }) =>
      items.some((payout) => payout.distributor === distributor && payout.epochId === Number(epoch.id)));
    transactions.push(await tools.claimOnSite(site, { account, chainId: config.chainId, client }, distributor));
  }
  await until(async () => ((await isSettled(epoch)) ? epoch : "Waiting until the chain shows all three claims."), { ...waiting, limitMs: SETTLED_WITHIN_MS });

  await note("Computing the first epoch again in a browser.", transactions);
  await tools.recomputeOnSite(site, distributor, epoch.id);
  return { distributor, epoch: epoch.id, root: epoch.root, total: epoch.total, transactions };
}
