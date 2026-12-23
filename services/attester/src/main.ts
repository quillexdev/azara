// Checks every proposal again, with its own RPC, its own copy of the transfers and the
// second engine, and confirms only what is identical. See docs/06 section 6.
//
// It serves every distributor that the factory created and that names its key as the
// attester, also when the publisher is somebody else. Such a proposal needs its ledger in
// the shared table, so without Azara's publisher it simply goes stale.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BlockFinder, safeBlock } from "@azara/chain/blocks";
import { chainVariables, listMaxPools, optionalUrl, privateKey, readChainConfig, urlList, weiAmount } from "@azara/chain/config";
import { Explorer } from "@azara/chain/explorer";
import { createKeeper } from "@azara/chain/transfers";
import { Rounds } from "@azara/chain/turns";
import { Outbox } from "@azara/chain/tx";
import { createOutboxStore, createTransferStore } from "@azara/db";
import { connect, createWatch, noteTransactions, repeat, startService, waitForFactory } from "@azara/shared";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";
import { readVerdict, releaseSchema, waitForEngine } from "./engine.ts";
import { noteStart, rememberTokens, syncDistributors, syncTokens, tidyUp } from "./follow.ts";
import type { FollowContext } from "./follow.ts";
import { NotYet, readPolicy } from "./review.ts";
import { refuse, runRound } from "./submit.ts";
import type { Attester, OwnDistributor } from "./submit.ts";

const MINUTE = 60_000;

await startService({
  name: "attester",
  schema: "attester",
  variables: {
    ...chainVariables,
    RPC_URLS_B: urlList,
    /** Whether RPC B belongs to somebody else than the RPC of the publisher. */
    ATTESTER_RPC_INDEPENDENT: z.enum(["true", "false"]).transform((value) => value === "true"),
    ATTESTER_PRIVATE_KEY: privateKey,
    MAX_TX_FEE_WEI: weiAmount,
    /** Holds the engine with its vectors and its verdict. The image brings it along. */
    ENGINE_DIR: z.string().default("engine"),
    /** Both only differ from engine/release.json when a newer engine replaces the one in the image. */
    ENGINE_URL: optionalUrl,
    ENGINE_SHA256: z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 hash").optional(),
  },
  singleton: true,
  prepare: async (env, tools) => {
    const config = readChainConfig(env);
    if (config.appEnv === "production" && !env.ATTESTER_RPC_INDEPENDENT) {
      throw new Error("ATTESTER_RPC_INDEPENDENT must be true in production");
    }
    const client = await connect({ ...config, urls: env.RPC_URLS_B }, tools);
    return { config, client, explorer: config.explorerApiUrl === null ? null : new Explorer(config.explorerApiUrl) };
  },
  run: async ({ env, database: { db }, log, signal, report, alert }, { config, client, explorer }) => {
    const account = privateKeyToAccount(env.ATTESTER_PRIVATE_KEY);
    // `ops` reads both before it deploys a factory, which names this wallet for good.
    report({ wallet: account.address.toLowerCase(), maxPools: listMaxPools(config) });
    const release = releaseSchema.parse(JSON.parse(await readFile(path.join(env.ENGINE_DIR, "release.json"), "utf8")));
    const engine = await waitForEngine({
      directory: env.ENGINE_DIR,
      url: env.ENGINE_URL ?? `https://github.com/quillexdev/azara/releases/download/${release.tag}/azara_engine`,
      sha256: env.ENGINE_SHA256 ?? release.engineSha256,
    }, { alert, log, signal, report });
    const verdict = await readVerdict(env.ENGINE_DIR, engine.sha256);
    report({ engine: verdict ?? { engineSha256: engine.sha256 }, rpcIndependent: env.ATTESTER_RPC_INDEPENDENT });
    log.info({ engine: engine.sha256 }, "the second engine answers every vector right");
    await waitForFactory({ log, signal, report }, client, config, () => noteStart(db, client, config.factory));

    const store = createTransferStore(db);
    const decided: Attester["decided"] = new Map();
    const outbox = new Outbox({
      store: createOutboxStore(db),
      client,
      account,
      maxFee: env.MAX_TX_FEE_WEI,
      refuse: (tx) => Promise.resolve(refuse({ decided }, tx)),
      onEvent: noteTransactions({ log, alert }),
    });
    const finder = new BlockFinder(client);
    const context: Attester = {
      db, client, finder, store, config, engine, outbox, log, alert, decided, strange: new Map(), rounds: new Rounds(),
    };
    const tokenOf = rememberTokens((hash) => readPolicy(db, hash).catch((error: unknown) => {
      if (error instanceof NotYet) return null; // somebody may still publish it
      throw error;
    }));
    const follow: FollowContext = {
      db, client, config, store, finder, explorer, tokenOf, log, keepFrom: createKeeper(finder), watch: createWatch(alert, "TASK_FAILING"),
      givenUp: new Map(), waiting: new Map(), readAgain: new Map(), rounds: { round: 0, apart: new Set() },
    };

    /** Null until they were read for the first time. */
    let states: OwnDistributor[] | null = null;
    const everyMs = config.appEnv === "rehearsal" ? 2_000 : 15_000;
    const task = { signal, log, alert };
    const note = (found: OwnDistributor[]) => {
      states = found;
      report({ served: found.length });
    };
    await Promise.all([
      // The known ones don't wait for the search for new ones, which can fail or take hours for reasons of its own.
      repeat({ ...task, name: "distributors", everyMs, limitMs: 20 * MINUTE }, (round) => syncDistributors({ db, client, explorer }, config, round)),
      repeat({ ...task, name: "attest", everyMs, limitMs: 20 * MINUTE }, (round) => runRound(context, note, round)),
      repeat({ ...task, name: "tokens", everyMs, limitMs: 30 * MINUTE }, async (round) => {
        if (states !== null) await syncTokens(follow, states, await safeBlock(client, config.safeMode), round);
      }),
      repeat({ ...task, name: "prune", everyMs: 60 * MINUTE, limitMs: 10 * MINUTE }, async () => {
        if (states !== null) await tidyUp(follow, states, await safeBlock(client, config.safeMode));
      }),
    ]);
  },
});
