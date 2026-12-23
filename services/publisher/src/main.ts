// Computes the payouts when a period ends, and proposes them. See docs/06 section 5.
import { BlockFinder } from "@azara/chain/blocks";
import { chainVariables, listMaxPools, privateKey, publicUrl, readChainConfig, urlList, weiAmount } from "@azara/chain/config";
import { Outbox } from "@azara/chain/tx";
import { createOutboxStore } from "@azara/db";
import { factoryAbi } from "@azara/protocol/abi";
import { connect, noteTransactions, repeat, startService, waitForFactory } from "@azara/shared";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { createRound } from "./round.ts";
import { createSpace } from "./space.ts";
import { refuse } from "./submit.ts";
import type { Publisher } from "./submit.ts";

const MINUTE = 60_000;

await startService({
  name: "publisher",
  variables: {
    ...chainVariables,
    RPC_URLS_A: urlList,
    PUBLISHER_PRIVATE_KEY: privateKey,
    MAX_TX_FEE_WEI: weiAmount,
    PUBLIC_API_URL: publicUrl,
    /** What the database may use of its volume, in gigabytes. */
    DATABASE_MAX_GB: z.coerce.number().positive().default(3.5),
  },
  singleton: true,
  prepare: async (env, tools) => {
    const config = readChainConfig(env);
    const client = await connect({ ...config, urls: env.RPC_URLS_A }, tools);
    return { config, client };
  },
  run: async ({ env, database: { db }, log, signal, report, alert }, { config, client }) => {
    const account = privateKeyToAccount(env.PUBLISHER_PRIVATE_KEY);
    // `ops` reads both before it deploys a factory, which names this wallet for good.
    report({ wallet: account.address.toLowerCase(), maxPools: listMaxPools(config) });
    const hasNewest = await waitForFactory({ log, signal, report }, client, config);
    const finder = new BlockFinder(client);
    const outbox = new Outbox({
      store: createOutboxStore(db),
      client,
      account,
      maxFee: env.MAX_TX_FEE_WEI,
      refuse: (tx) => refuse({ db, client, config, finder }, tx),
      onEvent: noteTransactions({ log, alert }),
    });
    if (hasNewest) {
      const named = await client.readContract({ abi: factoryAbi, address: config.factory, functionName: "publisher" });
      if (named.toLowerCase() !== outbox.sender) log.warn({ named, own: outbox.sender }, "the factory names another publisher for new distributors");
    }

    const context: Publisher = {
      db, client, config, outbox, publicApiUrl: env.PUBLIC_API_URL, log, alert, space: createSpace(db, env.DATABASE_MAX_GB), finder,
    };
    const isRehearsal = config.appEnv === "rehearsal";
    const work = createRound(context, { slotSeconds: isRehearsal ? 30n : 3_600n });
    const everyMs = isRehearsal ? 2_000 : 30_000;
    await repeat({ name: "publish", everyMs, limitMs: 20 * MINUTE, signal, log, alert }, async (round) => {
      report((await work(round)) ?? {});
    });
  },
});
