// The indexer for the tests of other services. It looks at the chain only when it is told to.
import { BlockFinder, safeBlock } from "@azara/chain/blocks";
import type { ChainConfig } from "@azara/chain/config";
import { createKeeper } from "@azara/chain/transfers";
import { createTransferStore } from "@azara/db";
import type { Db } from "@azara/db";
import { createWatch } from "@azara/shared";
import type { Logger } from "@azara/shared";
import type { PublicClient } from "viem";
import { syncContracts } from "../contracts.ts";
import { syncTokens } from "../token.ts";
import type { TokenContext } from "../token.ts";

type Options = { db: Db; client: PublicClient; config: ChainConfig; log: Logger };

/** Returns a function that brings the database up to date. The factory has to be registered first. */
export function createTestIndexer({ db, client, config, log }: Options): () => Promise<void> {
  const watch = createWatch(() => undefined, "INDEXER_LAG");
  const finder = new BlockFinder(client);
  const tokens: TokenContext = {
    db, client, config, explorer: null, store: createTransferStore(db), finder, keepFrom: createKeeper(finder), readAgain: new Map(),
    unanswered: new Map(), rounds: { round: 0, apart: new Set() }, watch, log,
  };
  const { signal } = new AbortController();
  return async () => {
    await syncContracts({ db, client, config, log, watch, signal });
    await syncTokens(tokens, await safeBlock(client, config.safeMode), signal);
  };
}
