// The public API. It reads what the indexer and the publisher have stored, and takes in only
// what proves itself: rules by their hash and messages by their signature. See docs/07.
import { once } from "node:events";
import { chainVariables, lowercaseAddress, readChainConfig, urlList } from "@azara/chain/config";
import { createReader } from "@azara/chain/clients";
import { Explorer } from "@azara/chain/explorer";
import { connect, startService } from "@azara/shared";
import { z } from "zod";
import { createApp } from "./app.ts";
import { startServer } from "./server.ts";

/**
 * The part of the RPC's pace that is left for contracts of strangers, so that they never slow down
 * the rest. It is the larger one, because checking a token takes many requests, and what Azara's
 * own contracts are asked travels together.
 */
const FOR_STRANGERS = 0.6;

await startService({
  name: "api",
  variables: {
    ...chainVariables,
    RPC_URLS_A: urlList,
    APP_COMMIT: z.string().min(7),
    PORT: z.coerce.number().int().default(8080),
    /** The website. Browsers let no other site send anything. */
    WEB_ORIGIN: z.url().transform((url) => new URL(url).origin),
    /** Distributors that the directory leaves out. */
    HIDDEN_DISTRIBUTORS: z
      .string()
      .default("")
      .transform((list) => list.split(",").map((address) => address.trim()).filter((address) => address !== ""))
      .pipe(z.array(lowercaseAddress)),
    /** Staging and production share it. Rehearsal has none. */
    INTERNAL_HMAC_SECRET: z.string().default(""),
    /** The server of the website has it too. Without it, everybody who reads the website counts as one client. */
    SITE_SERVER_KEY: z.string().default(""),
  },
  singleton: false,
  prepare: async (env, tools) => {
    const server = await startServer(env.PORT);
    const config = readChainConfig(env);
    const { chainId, requestsPerSecond } = config;
    const client = await connect({ chainId, urls: env.RPC_URLS_A, requestsPerSecond: requestsPerSecond * (1 - FOR_STRANGERS) }, tools);
    const strangers = createReader({ chainId, urls: env.RPC_URLS_A, requestsPerSecond: requestsPerSecond * FOR_STRANGERS });
    return { server, config, client, strangers };
  },
  run: async ({ env, database: { db }, log, signal }, { server, config, client, strangers }) => {
    server.serve(createApp({
      config, db, client, strangers, log,
      explorer: config.explorerApiUrl === null ? null : new Explorer(config.explorerApiUrl),
      commit: env.APP_COMMIT,
      webOrigin: env.WEB_ORIGIN,
      hidden: env.HIDDEN_DISTRIBUTORS,
      peerSecret: env.INTERNAL_HMAC_SECRET || null,
      siteKey: env.SITE_SERVER_KEY || null,
    }));
    if (!signal.aborted) await once(signal, "abort");
    await server.close();
  },
});
