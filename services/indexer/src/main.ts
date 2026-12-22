// Reads the chain into the database. Everything else reads the database.
import { safeBlock, blockTime } from "@azara/chain/blocks";
import { chainVariables, readChainConfig, urlList } from "@azara/chain/config";
import { Explorer } from "@azara/chain/explorer";
import { createKeeper } from "@azara/chain/transfers";
import { createTransferStore } from "@azara/db";
import { connect, createWatch, repeat, startService, waitForFactory } from "@azara/shared";
import { storeHead, syncContracts } from "./contracts.ts";
import { noteWaiting, registerFactory } from "./factory.ts";
import { prune } from "./jobs/prune.ts";
import { verifySources } from "./jobs/verify-source.ts";
import { syncTokens } from "./token.ts";
import type { TokenContext } from "./token.ts";

const MINUTE = 60_000;
const LATE_SECONDS = 300;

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
    await waitForFactory({ log, signal, report }, client, config.factory, async () => {
      await storeHead(db, await blockTime(client, "latest"), await safeBlock(client, config.safeMode));
      await noteWaiting(db, client, config.factory);
    });
    await registerFactory({ db, client, explorer }, config.chainId, config.factory);
    log.info({ factory: config.factory }, "following the contracts");

    const watch = createWatch(alert, "INDEXER_LAG");
    const tokens: TokenContext = { db, client, explorer, log, watch, store: createTransferStore(db), keepFrom: createKeeper(client) };
    // One RPC serves all of these, so together they stay within its limit.
    const everyMs = config.appEnv === "rehearsal" ? 1_000 : 4_000;
    const task = { signal, log, alert };
    await Promise.all([
      repeat({ ...task, name: "contracts", everyMs, limitMs: 10 * MINUTE }, async (round) => {
        const { latest } = await syncContracts({ db, client, config, log, watch, signal: round });
        const behind = Math.floor(Date.now() / 1_000) - Number(latest.timestamp);
        report({ latestBlock: latest.number.toString(), behindSeconds: behind });
        if (behind > LATE_SECONDS) alert("INDEXER_LAG", "the newest block that the RPC knows is more than five minutes old");
      }),
      repeat({ ...task, name: "tokens", everyMs: 2 * everyMs, limitMs: 30 * MINUTE }, async (round) => {
        await syncTokens(tokens, await safeBlock(client, config.safeMode), round);
      }),
      repeat({ ...task, name: "prune", everyMs: 60 * MINUTE, limitMs: 30 * MINUTE }, async (round) => {
        await prune(tokens, await safeBlock(client, config.safeMode), round);
      }),
      explorer === null
        ? Promise.resolve()
        : repeat({ ...task, name: "verify-source", everyMs: MINUTE, limitMs: 10 * MINUTE }, () => verifySources({ db, explorer, log })),
    ]);
  },
});
