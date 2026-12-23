// T7: three distributors of the Treasury pay out for three days without any help, and every look
// at them compares what happened with what should have. See docs/15 section 5.
//
// Anybody can claim for anybody, but the recipients are contracts that refuse ETH. So what the first
// two hold stays with them: when the time for claims is over, it goes back into the next pool, and
// a tiny amount keeps them busy. No contract can refuse the test dollars of the third one. What
// somebody claims of those is minted again.
import { maxPoolOf } from "@azara/chain/config";
import { chainHead, epochJobs, epochs, opsRuns } from "@azara/db/schema";
import { lowestMinAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { pause } from "@azara/shared";
import { and, asc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { encodeFunctionData, erc20Abi } from "viem";
import { mintAbi, sorted } from "../acceptance/distributors.ts";
import { Wallet } from "../acceptance/wallets.ts";
import type { ContractName } from "../contracts/build.ts";
import { planContracts } from "../contracts/plan.ts";
import type { Ops } from "./context.ts";
import { createOwn, giveGas, payIn } from "./distributors.ts";
import type { Pace } from "./pace.ts";
import { explain, NeedsAgent } from "./steps.ts";
import type { Progress } from "./steps.ts";
import { findStopped } from "./stopped.ts";

/** They can't be divided by six without a rest, so there is always something to round. */
const POOL_WEI = 100_000_000_000_007n;
const POOL_DOLLARS = 1_000_003n;
/** For a few dozen times that the first test wallet makes test tokens. */
const MINT_GAS = 2_000_000n;
/** A comparison is a little late sometimes. */
const LATE_MS = 60_000;

/** What the step remembers from one process to the next. `dollars` is the one of the three that pays test dollars. */
type Watch = { since: number; distributors: Address[]; dollars: Address };

export type SoakPace = Pick<Pace, "soak" | "driftMs" | "pollMs" | "balanceMs">;

export async function watchTestNetwork(ops: Ops, progress: Progress, signal: AbortSignal, pace: SoakPace): Promise<string> {
  const { detail, note } = progress;
  const round = typeof detail.round === "number" ? detail.round : 1;
  const mint = openMint(ops, signal, pace.pollMs);
  try {
    const known = detail.watch as Watch | undefined;
    const watch = known ?? { ...(await start(ops, progress, signal, pace, mint, `soak:${ops.commit.slice(0, 7)}:${round}`)), since: Date.now() };
    if (known === undefined) await note({ watch });
    return await keepWatching(ops, progress, signal, pace, mint, watch);
  } catch (error) {
    // What went wrong stays wrong for these three, so the next watch gets new ones and all of its time.
    if (error instanceof NeedsAgent) await note({ round: round + 1, watch: undefined, endsAt: undefined });
    throw error;
  }
}

type Mint = ReturnType<typeof openMint>;

/** The test tokens, and the wallet that can make more of them. */
function openMint(ops: Ops, signal: AbortSignal, pollMs: number) {
  const { config, client, wallets: [minter], treasury } = ops;
  if (minter === undefined) throw new Error("there are no test wallets");
  const contracts = planContracts(config.appEnv, treasury);
  const addressOf = (wanted: ContractName): Address => {
    const contract = contracts.find((planned) => planned.name === wanted);
    if (contract === undefined) throw new Error(`this environment has no ${wanted}`);
    return contract.address;
  };
  const wallet = new Wallet(minter, { chainId: config.chainId, client, signal, pollMs, height: 0n });
  return {
    factory: addressOf("AzaraFactory"), token: addressOf("StagingToken"), dollar: addressOf("StagingUSD"),
    /** Makes what `account` lacks to have this much. */
    fill: async (asset: Address, account: Address, amount: bigint): Promise<void> => {
      const balance = await client.readContract({ abi: erc20Abi, address: asset, functionName: "balanceOf", args: [account] });
      if (balance >= amount) return;
      await ops.withTreasury(signal, ({ treasury: opened }) => giveGas(ops, opened, wallet.address, MINT_GAS));
      await wallet.send({ to: asset, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, amount - balance] }) });
    },
  };
}

/** Creates the three distributors, or finds those that an earlier process has created. */
async function start(
  ops: Ops, { note }: Progress, signal: AbortSignal, { soak }: SoakPace, mint: Mint, name: string,
): Promise<Pick<Watch, "distributors" | "dollars">> {
  const { config } = ops;
  const { factory, token, dollar } = mint;
  const accounts = [factory, token, dollar];

  const common = { version: "azara-policy-1", chainId: String(config.chainId), periodSeconds: String(soak.period), minAmount: "0" } as const;
  // What is left over from rounding is not worth an epoch.
  const inEther = { ...common, asset: ZERO_ADDRESS, minPool: String(POOL_WEI / 2n) };
  const inDollars = { ...common, asset: dollar, minPool: String(POOL_DOLLARS / 2n) };
  const shares = sorted(accounts, (account) => account).map((account, i) => ({ account, share: String(i + 1) }));
  const minAmount = String(lowestMinAmount(maxPoolOf(config, ZERO_ADDRESS)));
  const plans: { kind: string; policy: Policy }[] = [
    { kind: "fixed", policy: { ...inEther, mode: "fixed-split", shares } },
    { kind: "holders", policy: { ...inEther, mode: "holders-twab", token, exclude: [], minAmount } },
    { kind: "dollars", policy: { ...inDollars, mode: "fixed-split", shares } },
  ];

  await note({ message: "Creating three test distributors." });
  for (const [i, account] of accounts.entries()) await mint.fill(token, account, BigInt(i + 1) * 10n ** 18n);

  const transactions: Hex[] = [];
  const distributors: Address[] = [];
  let dollars: Address | undefined;
  for (const { kind, policy } of plans) {
    const own = `${name}:${kind}`;
    const created = await ops.withTreasury(signal, async ({ treasury: opened }) => {
      const { address, hash } = await createOwn(ops, opened, { name: own, policy, timing: soak, signal });
      const paid = policy.asset === ZERO_ADDRESS ? [await payIn(opened, own, address, POOL_WEI)] : [];
      return { address, transactions: [hash, ...paid] };
    });
    transactions.push(...created.transactions);
    distributors.push(created.address);
    if (policy.asset === dollar) dollars = created.address;
  }
  if (dollars === undefined) throw new Error("none of them pays test dollars");
  await mint.fill(dollar, dollars, POOL_DOLLARS);
  await note({ transactions });
  return { distributors, dollars };
}

/** Returns once the comparisons with the chain cover the whole time, all three have paid out, and no proposal waits for its successor. */
async function keepWatching(
  ops: Ops, { note }: Progress, signal: AbortSignal, { soak, driftMs, balanceMs }: SoakPace, mint: Mint, watch: Watch,
): Promise<string> {
  let lookedAt = Date.now();
  for (;;) {
    signal.throwIfAborted();
    try {
      // One comparison in a row may be missing.
      const { opened, replaced, unreplaced, checks, watchedUntil, watched } = await look(ops, watch, 2 * driftMs + LATE_MS, soak.patience);
      lookedAt = Date.now();
      const left = soak.seconds - watched;
      const count = [...opened.values()].reduce((sum, epochsOpened) => sum + epochsOpened, 0);
      if (left <= 0 && unreplaced === 0 && watch.distributors.every((address) => (opened.get(address) ?? 0) > 0)) {
        return `Three test distributors opened ${count} epochs in ${describe(watched)}. ${describeStops(replaced)}, and ${checks} comparisons with the chain found no difference.`;
      }
      const message = `Three test distributors pay out on their own. So far they have opened ${count} epochs.`;
      await note({ message, endsAt: Math.max(Math.ceil(Date.now() / 1_000), Math.ceil(watchedUntil / 1_000 + Math.max(0, left))) }, "waiting");
      await mint.fill(mint.dollar, watch.dollars, POOL_DOLLARS);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NeedsAgent) throw error;
      if (Date.now() - lookedAt > soak.patience * 1_000) throw new NeedsAgent(`Nobody could look at the test network for ${describe(soak.patience)}: ${explain(error)}`);
      ops.log.warn({ err: error }, "could not look after the test distributors");
    }
    await pause(balanceMs, signal);
  }
}

/** `replaced` counts the proposals that the publisher had to make once more, for a reason that needs no look. */
function describeStops(replaced: number): string {
  if (replaced === 0) return "None was stopped";
  const which = replaced === 1 ? "1 proposal was" : `${replaced} proposals were`;
  return `${which} replaced, because nobody answered in time or money arrived at the last moment. None was stopped for another reason`;
}

const describe = (seconds: number) => (seconds >= 7_200 ? `${Math.round(seconds / 3_600)} hours` : `${Math.round(seconds / 60)} minutes`);

type Seen = {
  /** How many epochs each distributor has opened. */
  opened: Map<Address, number>;
  /** How many proposals came to nothing for a reason that needs no look, with and without a newer one by now. */
  replaced: number;
  unreplaced: number;
  checks: number;
  /** When the last comparison with the chain was, and how many seconds all of them cover. */
  watchedUntil: number;
  watched: number;
};

/** Fails with NeedsAgent for anything that must not happen on its own. */
async function look({ db }: Ops, { since, distributors }: Watch, longestGapMs: number, patience: number): Promise<Seen> {
  const [held, [rejected], known, checks, [head]] = await Promise.all([
    db.select().from(epochJobs).where(and(inArray(epochJobs.distributor, distributors), eq(epochJobs.state, "held"))),
    findStopped(db, distributors),
    db.select().from(epochs).where(inArray(epochs.distributor, distributors)),
    db.select().from(opsRuns)
      .where(and(eq(opsRuns.command, "drift-check"), gte(opsRuns.startedAt, new Date(since)), isNotNull(opsRuns.passed))).orderBy(asc(opsRuns.id)),
    db.select({ time: chainHead.latestTime }).from(chainHead),
  ]);
  const [stopped] = held;
  if (stopped !== undefined) throw new NeedsAgent(`The next epoch of ${stopped.distributor} was held: ${stopped.lastError ?? stopped.lastErrorCode ?? "no reason given"}`);
  // The publisher and the attester don't agree, or somebody else uses one of their keys.
  if (rejected !== undefined) throw new NeedsAgent(`Epoch ${rejected.id} of ${rejected.distributor} was cancelled by its ${rejected.by}.`);
  if (checks.some(({ summary }) => Array.isArray(summary.differences) && summary.differences.length > 0)) {
    throw new NeedsAgent("The database differed from the contracts.");
  }

  const now = head?.time ?? 0n;
  const opened = new Map<Address, number>();
  for (const distributor of distributors) {
    const times = known.flatMap((epoch) => (epoch.distributor === distributor && epoch.claimableAt !== null && epoch.claimableAt <= now ? [Number(epoch.claimableAt)] : []));
    opened.set(distributor, times.length);
    const quiet = Math.floor(Date.now() / 1_000) - Math.max(Math.floor(since / 1_000), ...times);
    if (quiet > patience) throw new NeedsAgent(`${distributor} has not opened an epoch for ${describe(quiet)}.`);
  }
  const cancelled = known.filter(({ status }) => status === "cancelled");
  const replaced = cancelled.filter(({ distributor, id }) => known.some((newer) => newer.distributor === distributor && newer.id > id)).length;
  const looks = checks.flatMap(({ passed, startedAt }) => (passed === true ? [startedAt.getTime()] : []));
  return {
    opened, replaced, unreplaced: cancelled.length - replaced,
    checks: looks.length, watchedUntil: looks.at(-1) ?? since, watched: coveredSeconds(since, looks, longestGapMs),
  };
}

/** The time between two comparisons counts only when they are close to each other. While the autopilot is away, nobody watches. */
export function coveredSeconds(since: number, looks: readonly number[], longestGapMs: number): number {
  let [covered, last] = [0, since];
  for (const time of looks) {
    if (time - last <= longestGapMs) covered += time - last;
    last = time;
  }
  return covered / 1_000;
}
