// What the fault tests need besides the world of the other suites: the switches of the private
// chain, the locks of the services, and what each service says about itself.
import { attesterHeartbeats, heartbeats, reviews } from "@azara/db/schema";
import type { Address, Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import { pause } from "@azara/shared";
import { and, eq } from "drizzle-orm";
import { decodeFunctionData } from "viem";
import type { z } from "zod";
import type { Run } from "../../command.ts";
import { lowercase, rehearsalAccess } from "../../context.ts";
import { databaseAdmin } from "../../database.ts";
import { backupVariables } from "../../jobs/database-backup.ts";
import { openRehearsalChain } from "../../rehearsal-chain.ts";
import type { Doors, RehearsalChain } from "../../rehearsal-chain.ts";
import type { ChainWorld } from "../chain/shared.ts";
import type { Scenario } from "../runner.ts";
import { newestBlock, patiently } from "../wallets.ts";
import { worldVariables } from "../world.ts";
import type { Worker } from "./control.ts";

export const faultVariables = { ...worldVariables, ...rehearsalAccess, ...databaseAdmin, ...backupVariables };

export type FaultRun = Run<z.infer<z.ZodObject<typeof faultVariables>>>;

export type FaultWorld = ChainWorld & { env: FaultRun["env"]; chain: RehearsalChain };
export type FaultScenario = Scenario<FaultWorld>;

const ALARM_WITHIN_MS = 60_000;
const BLOCKS_AT_ONCE = 50;

export function openPrivateChain({ RPC_URLS_A: [url = ""], CHAIN_ADMIN_SECRET: secret }: FaultRun["env"]): RehearsalChain {
  return openRehearsalChain(url, secret);
}

/** Shuts doors of the chain, and opens them again whatever happens. */
export async function withDoors<T>({ chain }: FaultWorld, doors: Doors, use: () => Promise<T>): Promise<T> {
  await chain.setDoors(doors);
  try {
    return await use();
  } finally {
    await chain.setDoors({});
  }
}

/** Asks until there is an answer. The text says what never came. */
export async function untilFound<T>({ signal }: Pick<FaultWorld, "signal">, what: string, ask: () => Promise<T | null>, seconds: number): Promise<T> {
  const deadline = Date.now() + 1_000 * seconds;
  for (;;) {
    const found = await ask();
    if (found !== null) return found;
    if (Date.now() > deadline) throw new Error(`${what} did not come within ${seconds} seconds`);
    await pause(500, signal);
    signal.throwIfAborted();
  }
}

/** Waits until a service raises an alarm that names this distributor. Returns what the alarm says. */
export function untilAlarm(world: FaultWorld, service: Worker, code: string, distributor: Address): Promise<string> {
  const { database: { db } } = world;
  const table = service === "attester" ? attesterHeartbeats : heartbeats;
  return untilFound(world, `an alarm ${code} of the ${service}`, async () => {
    const [row] = await db.select({ detail: table.detail }).from(table).where(eq(table.service, service));
    return row?.detail.alerts?.find((alert) => alert.code === code && alert.message.includes(distributor))?.message ?? null;
  }, ALARM_WITHIN_MS / 1_000);
}

export type Review = typeof reviews.$inferSelect;

/** What the attester has noted about an epoch. Null when it has not decided anything. */
export async function readReview({ database: { db } }: FaultWorld, distributor: Address, epochId: bigint): Promise<Review | null> {
  const [row] = await db.select().from(reviews).where(and(eq(reviews.distributor, distributor), eq(reviews.epochId, Number(epochId))));
  return row ?? null;
}

/**
 * Every call of an account to a distributor since a block, in order. Calls that failed are among
 * them, so nothing that was sent twice can hide.
 */
export async function callsOf({ client, link, signal }: FaultWorld, from: Address, distributor: Address, since: bigint): Promise<{ name: string; hash: Hex }[]> {
  const { number: latest } = await patiently(signal, () => newestBlock(link));
  const calls: { name: string; hash: Hex }[] = [];
  for (let first = since; first <= latest; first += BigInt(BLOCKS_AT_ONCE)) {
    const numbers = Array.from({ length: BLOCKS_AT_ONCE }, (_, i) => first + BigInt(i)).filter((number) => number <= latest);
    const blocks = await Promise.all(
      numbers.map((blockNumber) => patiently(signal, () => client.getBlock({ blockNumber, includeTransactions: true }))),
    );
    for (const { from: sender, to, input, hash } of blocks.flatMap(({ transactions }) => transactions)) {
      if (lowercase(sender) !== from || to === null || lowercase(to) !== distributor) continue;
      calls.push({ name: decodeFunctionData({ abi: distributorAbi, data: input }).functionName, hash });
    }
  }
  return calls;
}
