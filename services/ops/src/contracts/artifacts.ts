import type { Db } from "@azara/db";
import { contractArtifacts } from "@azara/db/schema";
import type { ContractBuilds } from "./build.ts";

/** What exists outside of the test suites. The indexer hands in the source of every new one. */
const PUBLISHED = ["AzaraFactory", "AzaraDistributor", "RevenueSplitter"] as const;

/**
 * Stores the build whose factory is on chain, because every distributor and splitter comes
 * out of that one. Nothing older stays, or the indexer could hand in another version.
 */
export async function storeArtifacts(db: Db, { contracts }: ContractBuilds, commit: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(contractArtifacts);
    await tx.insert(contractArtifacts).values(
      PUBLISHED.map((name) => {
        const { standardJson, abi, bytecode } = contracts[name];
        return { name, commit, standardJson, abi, bytecode };
      }),
    );
  });
}
