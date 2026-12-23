// What the launches on both networks have in common: create the factory, check it, publish its
// source, and give the operators their gas.
import { Explorer } from "@azara/chain/explorer";
import { Sourcify } from "@azara/chain/sourcify";
import { formatAmount } from "@azara/protocol";
import type { Hex } from "@azara/protocol";
import { pause } from "@azara/shared";
import { storeArtifacts } from "../contracts/artifacts.ts";
import { checkFactory } from "../contracts/check.ts";
import { deployFactory, deployTestAssets } from "../contracts/deploy.ts";
import { planContracts } from "../contracts/plan.ts";
import { verifySource } from "../contracts/verify.ts";
import { distributeGas } from "../funding.ts";
import { costOfCanary } from "./canary.ts";
import type { Ops } from "./context.ts";
import type { Pace } from "./pace.ts";
import { awaitServices, requireOperators } from "./services.ts";
import { NeedsAgent } from "./steps.ts";
import type { Progress } from "./steps.ts";

const ETH_DECIMALS = 18;
/** Ten attempts take almost 17 hours, because the pause doubles from 2 minutes up to 8 hours. */
const VERIFY_ATTEMPTS = 10;
const VERIFY_PAUSE_MS = 2 * 60_000;
const VERIFY_LONGEST_PAUSE_MS = 8 * 60 * 60_000;

const waitingWith = ({ note }: Progress, signal: AbortSignal, { pollMs, servicesMs }: Pace) => ({
  note: (message: string) => note({ message }), signal, everyMs: pollMs, limitMs: servicesMs,
});

/** Creates the factory with the very first transaction of the Treasury, or finds it. */
export async function createFactory(ops: Ops, pace: Pace, progress: Progress, signal: AbortSignal): Promise<string> {
  await requireOperators(ops, waitingWith(progress, signal, pace));
  await progress.note({ message: "Creating the factory." });
  const { address, hash } = await ops.withTreasury(signal, deployFactory);
  if (hash !== null) await progress.note({ transactions: [hash] });
  return `The factory is at ${address}.`;
}

/**
 * Compares the factory with the build. What is wrong with it stays wrong, so nothing tries again.
 * Only a factory that the RPC doesn't know yet may still appear.
 */
export async function checkDeployment(ops: Ops): Promise<string> {
  const checks = await checkFactory(ops);
  const wrong = checks.filter(({ passed }) => !passed);
  if (wrong.length > 0) {
    if (wrong.every(({ isMissing }) => isMissing === true)) throw new Error(`The RPC does not show the factory at ${ops.config.factory} yet.`);
    throw new NeedsAgent(`The factory is not what was built: ${wrong.map(({ name, detail }) => `${name}, ${detail}`).join(". ")}.`);
  }
  await storeArtifacts(ops.db, ops.builds, ops.commit);
  return `The factory passed ${checks.length} checks: its address, its code and every value that is fixed for good.`;
}

/** Creates the test tokens, if there are any, and waits until every service works with the contracts. */
export async function supplyServices(ops: Ops, pace: Pace, progress: Progress, signal: AbortSignal): Promise<string> {
  const { client, operators } = ops;
  const shares = await ops.withTreasury(signal, async (context) => {
    const deployments = await deployTestAssets(context);
    await progress.note({ message: "Sharing out gas.", transactions: isKnown(deployments.map(({ hash }) => hash)) });
    // The first payout comes after this step. If gas has become more expensive, it would find nothing left.
    const given = await distributeGas({ client, operators, treasury: context.treasury, keep: await costOfCanary(ops) });
    await progress.note({ transactions: isKnown(given.map(({ hash }) => hash)) });
    return given;
  });
  for (const { operator, address, isRefused } of shares) {
    if (!isRefused) continue;
    throw new NeedsAgent(`The ${operator} has got gas for weeks within the last days, and it is nearly gone, so it gets no more for now. Find out where the ETH of ${address} went.`);
  }
  const missing = shares.reduce((sum, share) => sum + share.missing, 0n);
  if (missing > 0n) throw new Error(`The Treasury needs ${formatAmount(missing, ETH_DECIMALS)} ETH more for the gas of the operators.`);
  await awaitServices(ops, waitingWith(progress, signal, pace));
  return "Every service works with the contracts, and both operators have gas for weeks.";
}

const isKnown = (hashes: readonly (Hex | null)[]): Hex[] => hashes.filter((hash) => hash !== null);

/** Publishes the source of every contract that the Treasury created. The explorer may be away for hours. */
export async function publishSources(ops: Ops, { note }: Progress, signal: AbortSignal): Promise<string> {
  const { config, treasury, builds, operators, minter } = ops;
  if (config.explorerApiUrl === null) return "This network has no explorer.";
  const context = {
    appEnv: config.appEnv, builds, operators, minter, signal,
    explorer: new Explorer(config.explorerApiUrl), sourcify: new Sourcify(config.chainId),
  };
  const contracts = planContracts(config.appEnv, treasury);
  const done = new Set<string>();
  for (let attempt = 1; ; attempt++) {
    const problems: string[] = [];
    for (const contract of contracts) {
      if (done.has(contract.name)) continue;
      const { verifiedBy, error } = await verifySource(context, contract);
      if (verifiedBy === null) problems.push(`${contract.name}: ${error ?? "no reason given"}`);
      else done.add(contract.name);
    }
    if (problems.length === 0) return `Anybody can read the source of ${[...done].join(", ")}.`;
    const message = `Nobody took the source yet. ${problems.join(". ")}`;
    if (attempt === VERIFY_ATTEMPTS) throw new Error(message);
    await note({ message }, "waiting");
    await pause(Math.min(VERIFY_PAUSE_MS * 2 ** (attempt - 1), VERIFY_LONGEST_PAUSE_MS), signal);
    signal.throwIfAborted();
  }
}
