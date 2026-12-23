// Waits for the owner's money, which is the only thing that starts a deployment. What this
// stores is what /launch shows, so it always says what has to happen next. See docs/10 section 6.
import { readSetting, writeSetting } from "@azara/db";
import { settings } from "@azara/db/schema";
import { formatAmount } from "@azara/protocol";
import { pause } from "@azara/shared";
import { eq } from "drizzle-orm";
import { estimateFunding } from "../funding.ts";
import type { Funding } from "../gas.ts";
import type { Ops } from "./context.ts";
import type { Progress } from "./steps.ts";

const ESTIMATE_EVERY_MS = 60 * 60_000;
const ETH_DECIMALS = 18;

export const hasFactory = async ({ client, config }: Pick<Ops, "client" | "config">): Promise<boolean> =>
  (await client.getCode({ address: config.factory })) !== undefined;

/** Takes the address and the amount back, so that nobody pays into a launch that may not go on. */
export async function hideFunding({ db }: Pick<Ops, "db">): Promise<void> {
  await db.delete(settings).where(eq(settings.key, "funding"));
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
 */
export async function waitForFunds(
  ops: Ops, { note }: Progress, signal: AbortSignal, { everyMs, whyNot = () => Promise.resolve(null) }: FundsOptions,
): Promise<string> {
  const { db, client, config, treasury: address } = ops;
  const unit = config.appEnv === "production" ? "ETH" : "testnet ETH";
  const show = (wei: bigint) => `${formatAmount(wei, ETH_DECIMALS)} ${unit}`;
  let estimatedAt = 0;
  for (;;) {
    signal.throwIfAborted();
    // Once the contracts exist, the money was for something, and nothing can stop that any more.
    const isThere = await hasFactory(ops);
    const reason = isThere ? null : await whyNot();
    if (reason === null) {
      const [balance, known] = await Promise.all([client.getBalance({ address }), readSetting(db, "funding")]);
      let asked = known?.address === address ? { requiredWei: known.requiredWei, costs: known.costs } : null;
      const isOutdated = Date.now() - estimatedAt >= ESTIMATE_EVERY_MS;
      if (asked === null || (balance === 0n && !isThere && isOutdated)) {
        asked = askFor(await estimateFunding(ops));
        estimatedAt = Date.now();
      }
      const required = BigInt(asked.requiredWei);
      await writeSetting(db, "funding", { address, ...asked, balanceWei: String(balance), checkedAt: Math.floor(Date.now() / 1_000) });
      if (isThere) return "The contracts exist already.";
      if (balance >= required) return `${show(balance)} arrived.`;
      const message = balance === 0n
        ? `Waiting for ${show(required)}.`
        : `${show(balance)} of ${show(required)} arrived. ${show(required - balance)} is missing.`;
      await note({ message }, "waiting");
    } else {
      await hideFunding(ops);
      await note({ message: reason }, "waiting");
    }
    await pause(everyMs, signal);
  }
}
