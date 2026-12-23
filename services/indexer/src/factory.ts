import { blockTime } from "@azara/chain/blocks";
import { creationBlock } from "@azara/chain/explorer";
import type { ChainConfig } from "@azara/chain/config";
import type { Explorer } from "@azara/chain/explorer";
import type { Db } from "@azara/db";
import { chainCursors, factories, settings, sourceChecks } from "@azara/db/schema";
import { factoryAbi } from "@azara/protocol/abi";
import type { Address } from "@azara/protocol";
import { eq, ne, sql } from "drizzle-orm";
import { encodeAbiParameters } from "viem";
import type { PublicClient } from "viem";
import { CONTRACTS } from "./contracts.ts";

const waitKey = (factory: Address) => `factory_wait_block:${factory}`;

/**
 * Remembers the block at which the wait for a factory began. The factory can only appear
 * after it, so this block is a safe place to start reading.
 */
export async function noteWaiting(db: Db, client: PublicClient, factory: Address): Promise<void> {
  const { number } = await blockTime(client, "latest");
  await db.insert(settings).values({ key: waitKey(factory), value: { block: number.toString() } }).onConflictDoNothing();
}

/**
 * Adds the factory that new distributors come from, and those before it, which are read as well.
 * Answers false while the newest one doesn't exist yet. Until then nobody has taken over from the others.
 */
export async function registerFactories(
  context: Parameters<typeof registerFactory>[0], { chainId, factory, olderFactories }: Pick<ChainConfig, "chainId" | "factory" | "olderFactories">,
): Promise<boolean> {
  for (const address of olderFactories) await registerFactory(context, chainId, address);
  if ((await context.client.getCode({ address: factory })) === undefined) return false;
  await registerFactory(context, chainId, factory);
  await context.db.update(factories).set({ retired: ne(factories.address, factory) });
  return true;
}

/** Does nothing for a factory that is known already. */
export async function registerFactory(
  { db, client, explorer }: { db: Db; client: PublicClient; explorer: Explorer | null },
  chainId: number,
  address: Address,
): Promise<void> {
  const [known] = await db.select().from(factories).where(eq(factories.address, address));
  if (known !== undefined) return;

  const read = { abi: factoryAbi, address } as const;
  const [publisher, attester, roleDelay, staleAfter, minReviewPeriod, maxReviewPeriod, minClaimWindow, maxClaimWindow] =
    await client.multicall({
      allowFailure: false,
      contracts: [
        { ...read, functionName: "publisher" },
        { ...read, functionName: "attester" },
        { ...read, functionName: "roleDelay" },
        { ...read, functionName: "staleAfter" },
        { ...read, functionName: "minReviewPeriod" },
        { ...read, functionName: "maxReviewPeriod" },
        { ...read, functionName: "minClaimWindow" },
        { ...read, functionName: "maxClaimWindow" },
      ],
    });
  const limits = { roleDelay, staleAfter, minReviewPeriod, maxReviewPeriod, minClaimWindow, maxClaimWindow };
  const [noted] = await db.select().from(settings).where(eq(settings.key, waitKey(address)));
  const waitedFrom = noted?.value.block;
  const deployBlock = typeof waitedFrom === "string" ? BigInt(waitedFrom) : await creationBlock(client, address, explorer);

  await db.transaction(async (tx) => {
    await tx.insert(factories).values({
      address,
      chainId: BigInt(chainId),
      deployBlock,
      publisher: publisher.toLowerCase() as Address,
      attester: attester.toLowerCase() as Address,
      params: {
        roleDelay: String(roleDelay),
        staleAfter: String(staleAfter),
        minReviewPeriod: String(minReviewPeriod),
        maxReviewPeriod: String(maxReviewPeriod),
        minClaimWindow: String(minClaimWindow),
        maxClaimWindow: String(maxClaimWindow),
      },
    });
    // Reading some blocks twice changes nothing, so an older cursor simply goes back.
    await tx
      .insert(chainCursors)
      .values({ stream: CONTRACTS, startBlock: deployBlock, nextBlock: deployBlock })
      .onConflictDoUpdate({
        target: chainCursors.stream,
        set: { nextBlock: sql`least(${chainCursors.nextBlock}, ${deployBlock}::bigint)` },
      });
    const constructorArgs = encodeAbiParameters(FACTORY_CONSTRUCTOR, [publisher, attester, limits]);
    await tx.insert(sourceChecks).values({ address, name: "AzaraFactory", constructorArgs }).onConflictDoNothing();
  });
}

const FACTORY_CONSTRUCTOR = [
  { name: "publisher", type: "address" },
  { name: "attester", type: "address" },
  {
    name: "limits",
    type: "tuple",
    components: [
      { name: "roleDelay", type: "uint64" },
      { name: "staleAfter", type: "uint64" },
      { name: "minReviewPeriod", type: "uint64" },
      { name: "maxReviewPeriod", type: "uint64" },
      { name: "minClaimWindow", type: "uint64" },
      { name: "maxClaimWindow", type: "uint64" },
    ],
  },
] as const;
