// T7: three distributors of the Treasury pay out for three days without any help, and every look
// at them compares what happened with what should have. See docs/15 section 5.
//
// Nobody claims from them. When the time for claims is over, the money goes back into the next
// pool, so a tiny amount keeps them busy.
import { maxPoolOf } from "@azara/chain/config";
import { chainHead, epochJobs, epochs, opsRuns } from "@azara/db/schema";
import { lowestMinAmount, ZERO_ADDRESS } from "@azara/protocol";
import type { Address, Hex, Policy } from "@azara/protocol";
import { pause } from "@azara/shared";
import { and, asc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { encodeFunctionData, erc20Abi } from "viem";
import { mintAbi, sorted } from "../acceptance/distributors.ts";
import { Wallet } from "../acceptance/wallets.ts";
import { lowercase } from "../context.ts";
import { planContracts } from "../contracts/plan.ts";
import type { ContractName } from "../contracts/build.ts";
import type { Ops } from "./context.ts";
import { createOwn, giveGas, payIn } from "./distributors.ts";
import type { Pace } from "./pace.ts";
import { explain, NeedsAgent } from "./steps.ts";
import type { Progress } from "./steps.ts";

/** They don't divide evenly, so there is always something to round. A holder of 1% still gets a payout that is large enough. */
const POOL_WEI = 100_000_000_000_007n;
const POOL_DOLLARS = 1_000_003n;
/** For the few times that the first test wallet makes test tokens. */
const MINT_GAS = 2_000_000n;
/** A comparison is a little late sometimes. */
const LATE_MS = 60_000;

/** What the step remembers from one process to the next. */
type Watch = { since: number; distributors: Address[] };

export type SoakPace = Pick<Pace, "soak" | "driftMs" | "pollMs" | "balanceMs">;

export async function watchTestNetwork(ops: Ops, progress: Progress, signal: AbortSignal, pace: SoakPace): Promise<string> {
  const { detail, note } = progress;
  const round = typeof detail.round === "number" ? detail.round : 1;
  try {
    const known = detail.watch as Watch | undefined;
    const watch = known ?? { distributors: await start(ops, progress, signal, pace, `soak:${ops.commit.slice(0, 7)}:${round}`), since: Date.now() };
    if (known === undefined) await note({ watch });
    return await keepWatching(ops, progress, signal, pace, watch);
  } catch (error) {
    // What went wrong stays wrong for these three, so the next watch gets new ones and all of its time.
    if (error instanceof NeedsAgent) await note({ round: round + 1, watch: undefined, endsAt: undefined });
    throw error;
  }
}

/** Creates the three distributors, or finds those that an earlier process has created. */
async function start(ops: Ops, { note }: Progress, signal: AbortSignal, { soak, pollMs }: SoakPace, name: string): Promise<Address[]> {
  const { config, client, wallets, treasury } = ops;
  const contracts = planContracts(config.appEnv, treasury);
  const addressOf = (wanted: ContractName): Address => {
    const contract = contracts.find((planned) => planned.name === wanted);
    if (contract === undefined) throw new Error(`this environment has no ${wanted}`);
    return contract.address;
  };
  const [token, dollar] = [addressOf("StagingToken"), addressOf("StagingUSD")];
  const [minter, ...others] = wallets;
  if (minter === undefined) throw new Error("there are no test wallets");
  const accounts = others.map(({ address }) => lowercase(address)).slice(0, 5);

  const common = { version: "azara-policy-1", chainId: String(config.chainId), periodSeconds: String(soak.period), minAmount: "0" } as const;
  // What is left over from rounding is not worth an epoch.
  const ether = { ...common, asset: ZERO_ADDRESS, minPool: String(POOL_WEI / 2n) };
  const dollars = { ...common, asset: dollar, minPool: String(POOL_DOLLARS / 2n) };
  const shares = sorted(accounts, (account) => account).map((account, i) => ({ account, share: String(i + 1) }));
  const minAmount = String(lowestMinAmount(maxPoolOf(config, ZERO_ADDRESS)));
  const plans: { kind: string; policy: Policy }[] = [
    { kind: "fixed", policy: { ...ether, mode: "fixed-split", shares } },
    { kind: "holders", policy: { ...ether, mode: "holders-twab", token, exclude: [], minAmount } },
    { kind: "dollars", policy: { ...dollars, mode: "fixed-split", shares } },
  ];

  await note({ message: "Creating three test distributors." });
  await ops.withTreasury(signal, ({ treasury: opened }) => giveGas(ops, opened, lowercase(minter.address), MINT_GAS));
  const bank = new Wallet(minter, { chainId: config.chainId, client, signal, pollMs, height: 0n });
  const mintOnce = async (asset: Address, to: Address, amount: bigint) => {
    const balance = await client.readContract({ abi: erc20Abi, address: asset, functionName: "balanceOf", args: [to] });
    if (balance === 0n) await bank.send({ to: asset, data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [to, amount] }) });
  };
  for (const [i, account] of accounts.entries()) await mintOnce(token, account, BigInt(i + 1) * 10n ** 18n);

  const transactions: Hex[] = [];
  const distributors: Address[] = [];
  for (const { kind, policy } of plans) {
    const own = `${name}:${kind}`;
    const created = await ops.withTreasury(signal, async ({ treasury: opened }) => {
      const { address, hash } = await createOwn(ops, opened, { name: own, policy, timing: soak, signal });
      const paid = policy.asset === ZERO_ADDRESS ? [await payIn(opened, own, address, POOL_WEI)] : [];
      return { address, transactions: [hash, ...paid] };
    });
    if (policy.asset === dollar) await mintOnce(dollar, created.address, POOL_DOLLARS);
    transactions.push(...created.transactions);
    distributors.push(created.address);
  }
  await note({ transactions });
  return distributors;
}

/** Returns once the comparisons with the chain cover the whole time and all three have paid out. */
async function keepWatching(ops: Ops, { note }: Progress, signal: AbortSignal, { soak, driftMs, balanceMs }: SoakPace, watch: Watch): Promise<string> {
  let lookedAt = Date.now();
  for (;;) {
    signal.throwIfAborted();
    try {
      // One comparison in a row may be missing.
      const { opened, checks, watchedUntil, watched } = await look(ops, watch, 2 * driftMs + LATE_MS, soak.patience);
      lookedAt = Date.now();
      const left = soak.seconds - watched;
      const count = [...opened.values()].reduce((sum, epochsOpened) => sum + epochsOpened, 0);
      if (left <= 0 && watch.distributors.every((address) => (opened.get(address) ?? 0) > 0)) {
        return `Three test distributors opened ${count} epochs in ${describe(watched)}. None was stopped, and ${checks} comparisons with the chain found no difference.`;
      }
      const message = `Three test distributors pay out on their own. So far they have opened ${count} epochs.`;
      await note({ message, endsAt: Math.max(Math.ceil(Date.now() / 1_000), Math.ceil(watchedUntil / 1_000 + Math.max(0, left))) }, "waiting");
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NeedsAgent) throw error;
      if (Date.now() - lookedAt > soak.patience * 1_000) throw new NeedsAgent(`Nobody could look at the test network for ${describe(soak.patience)}: ${explain(error)}`);
      ops.log.warn({ err: error }, "could not look at the test distributors");
    }
    await pause(balanceMs, signal);
  }
}

const describe = (seconds: number) => (seconds >= 7_200 ? `${Math.round(seconds / 3_600)} hours` : `${Math.round(seconds / 60)} minutes`);

type Seen = {
  /** How many epochs each distributor has opened. */
  opened: Map<Address, number>;
  checks: number;
  /** When the last comparison with the chain was, and how many seconds all of them cover. */
  watchedUntil: number;
  watched: number;
};

/** Fails with NeedsAgent for anything that must not happen on its own. */
async function look({ db }: Ops, { since, distributors }: Watch, longestGapMs: number, patience: number): Promise<Seen> {
  const [held, known, checks, [head]] = await Promise.all([
    db.select().from(epochJobs).where(and(inArray(epochJobs.distributor, distributors), eq(epochJobs.state, "held"))),
    db.select().from(epochs).where(inArray(epochs.distributor, distributors)),
    db.select().from(opsRuns)
      .where(and(eq(opsRuns.command, "drift-check"), gte(opsRuns.startedAt, new Date(since)), isNotNull(opsRuns.passed))).orderBy(asc(opsRuns.id)),
    db.select({ time: chainHead.latestTime }).from(chainHead),
  ]);
  const [stopped] = held;
  if (stopped !== undefined) throw new NeedsAgent(`The next epoch of ${stopped.distributor} was held: ${stopped.lastError ?? stopped.lastErrorCode ?? "no reason given"}`);
  // A proposal that nobody answered in time is replaced without any help. A rejected one means
  // that the publisher and the attester don't agree.
  const rejected = known.find(({ cancelledAs }) => cancelledAs === "attester" || cancelledAs === "issuer");
  if (rejected !== undefined) throw new NeedsAgent(`Epoch ${rejected.id} of ${rejected.distributor} was cancelled by its ${String(rejected.cancelledAs)}.`);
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
  const looks = checks.flatMap(({ passed, startedAt }) => (passed === true ? [startedAt.getTime()] : []));
  return { opened, checks: looks.length, watchedUntil: looks.at(-1) ?? since, watched: coveredSeconds(since, looks, longestGapMs) };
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
