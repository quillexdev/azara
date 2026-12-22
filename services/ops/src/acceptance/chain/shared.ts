// What several scenarios use. Each part is made once, by whoever needs it first, because the API
// accepts only ten sets of rules per minute and every new contract costs gas.
import type { FixedPolicy, Hex } from "@azara/protocol";
import type { Asset } from "@azara/chain/config";
import { present } from "../check.ts";
import { createDistributor, fixedRules, HOUR, publishRules } from "../distributors.ts";
import type { NewContracts } from "../distributors.ts";
import type { Notes, Scenario } from "../runner.ts";
import type { World } from "../world.ts";
import { observeHolders } from "./holders.ts";
import type { HoldersRun } from "./holders.ts";

export type Rules = { policy: FixedPolicy; hash: Hex };

export type ChainWorld = World & {
  /** Pays five accounts in ETH, each a different share. */
  fiveShares: () => Promise<Rules>;
  dollar: Asset;
  /** Pays three accounts the same amount of test dollars. */
  dollarShares: () => Promise<Rules>;
  /** One period of a token with 25 wallets. */
  holders: () => Promise<HoldersRun>;
  /** A distributor whose first period starts later, so that nothing happens to it on its own. */
  resting: () => Promise<NewContracts>;
  /** The same, together with a splitter that passes 30% on. */
  splitting: () => Promise<NewContracts>;
};

export type ChainScenario = Scenario<ChainWorld>;

export const SHARE_BPS = 3_000;

export function shareWorld(world: World): ChainWorld {
  const { config, recipients, wallets } = world;
  const dollar = present(config.assets.find(({ decimals }) => decimals === 6), "there is no asset with six decimals");
  const publish = async (policy: FixedPolicy): Promise<Rules> => ({ policy, hash: await publishRules(world, policy) });
  // What these do is written down here, and not in the scenario that happened to be first.
  const notes: Notes = { transaction: () => undefined, evidence: () => undefined };
  const fiveShares = once(() =>
    publish(fixedRules(world, recipients.map(({ address }, i) => ({ account: address, share: [40n, 25n, 20n, 10n, 5n][i] ?? 1n })))),
  );
  const rest = async (splitter?: { beneficiary: World["recipients"][number]["address"]; shareBps: number }) => {
    const [{ hash }, { timestamp }] = await Promise.all([fiveShares(), world.client.getBlock()]);
    return await createDistributor(world, notes, {
      issuer: world.nextIssuer(), policyHash: hash, startAt: timestamp + HOUR, reviewPeriod: world.limits.minReviewPeriod + 1n, claimWindow: 2n * HOUR,
      ...(splitter === undefined ? {} : { splitter }),
    });
  };
  return {
    ...world, dollar, fiveShares,
    dollarShares: once(() =>
      publish(fixedRules(world, recipients.slice(0, 3).map(({ address }) => ({ account: address, share: 1n })), { asset: dollar.address, minPool: 1_000_000n })),
    ),
    holders: once(() => observeHolders(world)),
    resting: once(() => rest()),
    splitting: once(() => rest({ beneficiary: present(wallets[14], "there is no beneficiary").address, shareBps: SHARE_BPS })),
  };
}

function once<T>(make: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= make());
}
