// Both engines, side by side. They share no code, so each of them shows what the other gets wrong.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { readEpoch } from "@azara/chain/distributor";
import type { Db } from "@azara/db";
import { ledgers } from "@azara/db/schema";
import { AzaraError, computeEpoch, ENGINE_EXIT_CODES, hashLedger, isEngineErrorCode, writeResult } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { eq } from "drizzle-orm";
import type { PublicClient } from "viem";
import { must } from "./acceptance/check.ts";
import { runProgram } from "./acceptance/programs.ts";
import type { Outcome } from "./command.ts";

export const ENGINE_FOLDER = fileURLToPath(new URL("../../../engine/", import.meta.url));
export const ENGINE = path.join(ENGINE_FOLDER, "azara_engine");
const LIMIT_MS = 5 * 60_000;

/** What the engine of the publisher says: the text of the result, or the name of the error. */
export function askFirst(ledger: Uint8Array): string {
  try {
    return new TextDecoder().decode(writeResult(computeEpoch(ledger)));
  } catch (error) {
    if (error instanceof AzaraError && isEngineErrorCode(error.code)) return error.code;
    throw error;
  }
}

/** What the engine of the attester says, in the same words. */
export async function askSecond(ledger: Uint8Array, signal: AbortSignal): Promise<string> {
  const { exitCode, output, complaint } = await runProgram(ENGINE, [], { input: ledger, env: {}, limitMs: LIMIT_MS, signal });
  if (exitCode === 0) return output.toString("utf8");
  const code = complaint.trim();
  must(isEngineErrorCode(code) && ENGINE_EXIT_CODES[code] === exitCode && output.length === 0, `the engine ended with ${exitCode} and says "${code}"`);
  return code;
}

/** Everything about a result but its payouts, which can be many. */
const headOf = (answer: string) => (isEngineErrorCode(answer) ? [answer] : answer.split("\n").slice(1, 7));

/** Computes the ledger of an epoch with both engines. Passes when they agree with each other and with the contract. */
export async function compareEngines(
  { db, client, signal }: { db: Db; client: PublicClient; signal: AbortSignal }, distributor: Address, epochId: bigint,
): Promise<Outcome> {
  const epoch = await readEpoch(client, distributor, epochId);
  if (epoch === null) throw new Error(`${distributor} has no epoch ${epochId}`);
  const { status, dataHash, root, total } = epoch;
  const [stored] = await db.select({ body: ledgers.bodyGzip }).from(ledgers).where(eq(ledgers.dataHash, dataHash));
  if (stored === undefined) throw new Error(`Azara doesn't have the ledger ${dataHash} of this epoch`);
  const ledger = new Uint8Array(gunzipSync(stored.body));
  must(hashLedger(ledger) === dataHash, `the ledger that is stored as ${dataHash} has another hash`);

  const [first, second] = [askFirst(ledger), await askSecond(ledger, signal)];
  const proposed = [`root,${root}`, `total,${total}`];
  return {
    passed: first === second && proposed.every((line) => headOf(first).includes(line)),
    summary: { distributor, epochId, status, dataHash, enginesAgree: first === second, first: headOf(first), second: headOf(second), proposed },
  };
}
