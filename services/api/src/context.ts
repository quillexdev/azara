// What the routes work with. Tests put one together by hand and need no port.
import type { ChainConfig } from "@azara/chain/config";
import type { Explorer } from "@azara/chain/explorer";
import type { Db } from "@azara/db";
import type { Address } from "@azara/protocol";
import type { Logger } from "@azara/shared";
import type { HttpBindings } from "@hono/node-server";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { PublicClient } from "viem";

export type ApiContext = {
  config: ChainConfig;
  db: Db;
  /** For Azara's contracts and the assets that Azara supports. */
  client: PublicClient;
  /**
   * For contracts that anybody may have written. viem puts calls of the same moment into one
   * request, and a hostile contract can use up the gas of all of them.
   */
  strangers: PublicClient;
  explorer: Explorer | null;
  log: Logger;
  commit: string;
  /** The website. No other origin may write. */
  webOrigin: string;
  /** Distributors that the directory and the statistics leave out, besides those in the settings. */
  hidden: readonly Address[];
  /** Proves a request of the other environment. Null when this environment has none. */
  peerSecret: string | null;
  /** Marks a request of the website's server, which asks for many visitors. Null when there is no such server. */
  siteKey: string | null;
};

/** `visitor` is the same for all requests of one client, see middleware/rate-limit.ts. */
export type AppEnv = { Bindings: Partial<HttpBindings>; Variables: { requestId: string; visitor: string } };
export type App = OpenAPIHono<AppEnv>;
