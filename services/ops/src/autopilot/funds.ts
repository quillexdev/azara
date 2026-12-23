// Waits for the owner's money, which is the only thing that starts a deployment. What this
// stores is what /launch shows, so it always says what has to happen next. See docs/10 section 6.
import { readSetting, writeSetting } from "@azara/db";
import { formatAmount } from "@azara/protocol";
import { pause } from "@azara/shared";
import { estimateFunding } from "../funding.ts";
import type { Funding } from "../gas.ts";
import type { Ops } from "./context.ts";
import { explain, NeedsAgent } from "./steps.ts";
import type { Progress } from "./steps.ts";

const ESTIMATE_EVERY_MS = 60 * 60_000;
const ETH_DECIMALS = 18;

export const hasFactory = async ({ client, config }: Pick<Ops, "client" | "config">): Promise<boolean> =>
  (await client.getCode({ address: config.factory })) !== undefined;

/** Takes the address and the amount back, so that nobody pays into a launch that may not go on. The amount is not forgotten. */
export async function hideFunding({ db }: Pick<Ops, "db">): Promise<void> {
  const funding = await readSetting(db, "funding");
  if (funding !== null && funding.isHidden !== true) await writeSetting(db, "funding", { ...funding, isHidden: true });
}

const askFor = ({ required, deploy, tests, canary, reserve }: Funding) => ({
  requiredWei: String(required),
  costs: { deployWei: String(deploy), testsWei: String(tests), canaryWei: String(canary), reserveWei: String(reserve) },
});

export type FundsOptions = {
  everyMs: number;
  /** Why nobody should pay right now. Null when they can. It is not asked any more once the contracts exist. */
  whyNot?: () => Promise<string | null>;
};

/**
 * Returns as soon as the Treasury holds what the launch needs. The amount follows the price of
 * gas until the first money arrives. From then on it stays, because the rest may be on its way.
 * That is also so after a time in which nobody should pay, and in a later release.
 */
export async function waitForFunds(
  ops: Ops, { note }: Progress, signal: AbortSignal, { everyMs, whyNot = () => Promise.resolve(null) }: FundsOptions,
): Promise<string> {
  const look = openLook(ops, whyNot);
  for (;;) {
    signal.throwIfAborted();
    try {
      const { isOver, message } = await look();
      if (isOver) return message;
      await note({ message }, "waiting");
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof NeedsAgent) throw error;
      // This can last for days, so an RPC or a database that is away must not use up the tries of the step.
      ops.log.warn({ err: error }, "could not look for the funds");
      const message = `Trying again after a problem: ${explain(error)}`;
      await note({ message }, "waiting").catch(() => undefined); // the database may be what is away
    }
    await pause(everyMs, signal);
  }
}

type Seen = {
  isOver: boolean;
  /** What /launch shows. */
  message: string;
};

/** Returns a function that looks once, and stores what the Treasury has and needs. */
function openLook(ops: Ops, whyNot: () => Promise<string | null>): () => Promise<Seen> {
  const { db, client, config, treasury: address } = ops;
  const unit = config.appEnv === "production" ? "ETH" : "testnet ETH";
  const show = (wei: bigint) => `${formatAmount(wei, ETH_DECIMALS)} ${unit}`;
  let estimatedAt = 0;
  return async () => {
    // Once the contracts exist, the money was for something, and nothing can stop that any more.
    const isThere = await hasFactory(ops);
    const reason = isThere ? null : await whyNot();
    if (reason !== null) {
      await hideFunding(ops);
      return { isOver: false, message: reason };
    }
    const [balance, known] = await Promise.all([client.getBalance({ address }), readSetting(db, "funding")]);
    const last = known?.address === address ? known : null;
    // Right after the first money, a server that is behind still finds none. So the look before this one counts as well.
    const hasMoney = balance > 0n || BigInt(last?.balanceWei ?? 0) > 0n;
    const isKept = last !== null && (hasMoney || isThere || Date.now() - estimatedAt < ESTIMATE_EVERY_MS);
    const { requiredWei, costs } = isKept ? last : askFor(await estimateFunding(ops));
    await writeSetting(db, "funding", { address, requiredWei, costs, balanceWei: String(balance), checkedAt: Math.floor(Date.now() / 1_000) });
    if (!isKept) estimatedAt = Date.now(); // not before it is stored, or an older amount would stay for another hour
    if (isThere) return { isOver: true, message: "The contracts exist already." };
    const required = BigInt(requiredWei);
    if (balance >= required) return { isOver: true, message: `${show(balance)} arrived.` };
    const message = balance === 0n
      ? `Waiting for ${show(required)}.`
      : `${show(balance)} of ${show(required)} arrived. ${show(required - balance)} is missing.`;
    return { isOver: false, message };
  };
}
