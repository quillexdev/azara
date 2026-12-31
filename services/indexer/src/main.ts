// Reads the chain into the database. Everything else reads the database.
import { BlockFinder, blockTime, safeBlock } from "@azara/chain/blocks";
import { chainVariables, readChainConfig, urlList } from "@azara/chain/config";
import { Explorer } from "@azara/chain/explorer";
import { Sourcify } from "@azara/chain/sourcify";
import { createKeeper } from "@azara/chain/transfers";
import { createTransferStore } from "@azara/db";
import { connect, createWatch, repeat, startService, waitForFactory } from "@azara/shared";
import { storeHead, syncContracts } from "./contracts.ts";
import { noteWaiting, registerFactories } from "./factory.ts";
import { prune } from "./jobs/prune.ts";
import { verifySources } from "./jobs/verify-source.ts";
import { syncTokens } from "./token.ts";
import type { TokenContext } from "./token.ts";

const MINUTE = 60_000;

await startService({
  name: "indexer",
  variables: { ...chainVariables, RPC_URLS_A: urlList },
  singleton: true,
  prepare: async (env, tools) => {
    const config = readChainConfig(env);
    const client = await connect({ ...config, urls: env.RPC_URLS_A }, tools);
    return { config, client, explorer: config.explorerApiUrl === null ? null : new Explorer(config.explorerApiUrl) };
  },
  run: async ({ database: { db }, log, signal, report, alert }, { config, client, explorer }) => {
    await waitForFactory({ log, signal, report }, client, config, async () => {
      await storeHead(db, await blockTime(client, "latest"), await safeBlock(client, config.safeMode));
      await noteWaiting(db, client, config.factory);
    });
    let hasNewest = await registerFactories({ db, client, explorer }, config);
    log.info({ factory: config.factory, hasNewest }, "following the contracts");

    const watch = createWatch(alert, "INDEXER_LAG");
    const finder = new BlockFinder(client);
    const tokens: TokenContext = {
      db, client, config, explorer, log, watch, store: createTransferStore(db), finder, keepFrom: createKeeper(finder), readAgain: new Map(),
      unanswered: new Map(), rounds: { round: 0, apart: new Set() },
    };
    // One RPC serves all of these, so together they stay within its limit.
    const everyMs = config.appEnv === "rehearsal" ? 1_000 : 4_000;
    const task = { signal, log, alert };
    await Promise.all([
      repeat({ ...task, name: "contracts", everyMs, limitMs: 10 * MINUTE }, async (round) => {
        // Between two rounds, because a new factory sets back the block that the next one begins with.
        if (!hasNewest) hasNewest = await registerFactories({ db, client, explorer }, config);
        const { latest } = await syncContracts({ db, client, config, log, watch, signal: round });
        report({ latestBlock: latest.number.toString(), behindSeconds: Math.floor(Date.now() / 1_000) - Number(latest.timestamp) });
      }),
      repeat({ ...task, name: "tokens", everyMs: 2 * everyMs, limitMs: 30 * MINUTE }, async (round) => {
        await syncTokens(tokens, await safeBlock(client, config.safeMode), round);
      }),
      repeat({ ...task, name: "prune", everyMs: 60 * MINUTE, limitMs: 30 * MINUTE }, async (round) => {
        await prune(tokens, await safeBlock(client, config.safeMode), round);
      }),
      explorer === null
        ? Promise.resolve()
        : repeat({ ...task, name: "verify-source", everyMs: MINUTE, limitMs: 30 * MINUTE }, async (round) => {
          await verifySources({ db, explorer, sourcify: new Sourcify(config.chainId), log }, round);
        }),
    ]);
  },
});
