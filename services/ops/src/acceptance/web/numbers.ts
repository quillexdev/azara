// The numbers of the home page once more, added up from the chain itself. The API and the tables of
// the indexer have no part in it, only the list of what `ops` has hidden comes from there.
import { readLogs } from "@azara/chain/logs";
import { readSetting } from "@azara/db";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi, EPOCH_STATUSES, factoryAbi } from "@azara/protocol/abi";
import { decodeEventLog, encodeEventTopics } from "viem";
import { lowercase } from "../../context.ts";
import { patiently } from "../wallets.ts";
import type { Site } from "../world.ts";

export type Totals = {
  distributors: number;
  epochsOpened: number;
  /** By asset. An asset is only here once an epoch that pays it has opened. */
  claimed: ReadonlyMap<Address, bigint>;
};

/** Everybody could claim from an epoch that has one of these now. */
const HAS_OPENED = ["Open", "Ended", "Closed"];
const READ_AT_ONCE = 50;

type Reads = Pick<Site, "client" | "config" | "database" | "signal">;

/** Returns a function that adds up everything at the newest block. It looks for new distributors from where it stopped. */
export function createSum({ client, config, database, signal }: Reads): () => Promise<Totals> {
  const topics = encodeEventTopics({ abi: factoryAbi, eventName: "DistributorCreated" });
  const supported = new Set(config.assets.map(({ address }) => address));
  /** What a factory has created stays with Azara when another one takes its place. */
  const factories = [config.factory, ...config.olderFactories];
  /** With the asset of each. */
  const created = new Map<Address, Address>();
  let next = 0n;

  return async () => {
    const { number: blockNumber } = await patiently(signal, () => client.getBlock());
    await readLogs(client, { address: factories, topics, fromBlock: next, toBlock: blockNumber, signal }, (logs, upTo) => {
      for (const { topics: found, data } of logs) {
        const { args } = decodeEventLog({ abi: factoryAbi, eventName: "DistributorCreated", topics: found as [Hex, ...Hex[]], data });
        created.set(lowercase(args.distributor), lowercase(args.asset));
      }
      next = upTo + 1n;
      return Promise.resolve();
    });
    const hidden = (await readSetting(database.db, "hidden_distributors"))?.addresses ?? [];
    const listed = [...created].filter(([address, asset]) => supported.has(asset) && !hidden.includes(address));
    const claimed = new Map<Address, bigint>();
    let epochsOpened = 0;
    for (let i = 0; i < listed.length; i += READ_AT_ONCE) {
      signal.throwIfAborted();
      await Promise.all(listed.slice(i, i + READ_AT_ONCE).map(async ([address, asset]) => {
        const read = { abi: distributorAbi, address, blockNumber } as const;
        const count = await patiently(signal, () => client.readContract({ ...read, functionName: "epochCount" }));
        const ids = Array.from({ length: Number(count) }, (_, epoch) => BigInt(epoch + 1));
        const epochs = await Promise.all(ids.map((id) => patiently(signal, async () => {
          const [{ claimed: amount }, status] = await Promise.all([
            client.readContract({ ...read, functionName: "epoch", args: [id] }),
            client.readContract({ ...read, functionName: "statusOf", args: [id] }),
          ]);
          return { amount, hasOpened: HAS_OPENED.includes(EPOCH_STATUSES[status] ?? "") };
        })));
        const opened = epochs.filter(({ hasOpened }) => hasOpened);
        if (opened.length === 0) return;
        epochsOpened += opened.length;
        claimed.set(asset, opened.reduce((sum, { amount }) => sum + amount, claimed.get(asset) ?? 0n));
      }));
    }
    return { distributors: listed.length, epochsOpened, claimed };
  };
}
