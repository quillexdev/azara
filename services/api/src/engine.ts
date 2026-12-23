import type { Db } from "@azara/db";
import { attesterHeartbeats } from "@azara/db/schema";
import { verdictSchema } from "@azara/protocol/api";
import type { EngineLevel, Verdict } from "@azara/protocol/api";
import { eq } from "drizzle-orm";
import { z } from "zod";
import lastBuild from "../../../engine/verdict.json" with { type: "json" };

const BUNDLED = verdictSchema.parse(lastBuild);
/** Nothing is claimed about an engine that came without a verdict. */
const NO_VERDICT: Verdict = {
  level: "unknown", engineSha256: "unknown", sourceCommit: "unknown", rattleCommit: null, axioms: [], provedAt: null, properties: [],
};
const hashOnly = z.object({ engineSha256: z.string() }).catch({ engineSha256: NO_VERDICT.engineSha256 });

/**
 * The engine that the attester says it runs, and whether it has an RPC of its own. Before it has
 * said anything, the verdict is the one of the last build.
 */
export async function readEngine(db: Db): Promise<{ engine: Verdict; rpcIndependent: boolean }> {
  const [beat] = await db.select({ detail: attesterHeartbeats.detail }).from(attesterHeartbeats).where(eq(attesterHeartbeats.service, "attester"));
  const rpcIndependent = beat?.detail.rpcIndependent === true;
  const reported = beat?.detail.engine;
  if (reported === undefined) return { engine: BUNDLED, rpcIndependent };
  const verdict = verdictSchema.safeParse(reported);
  return { engine: verdict.success ? verdict.data : { ...NO_VERDICT, ...hashOnly.parse(reported) }, rpcIndependent };
}

const LANGUAGES: Record<EngineLevel, string | null> = { rust: "Rust", "rattle-safe": "Rattle", "rattle-proved": "Rattle", unknown: null };

/** Who works on an epoch, and the hash of the engine that has checked it, as far as Azara knows. */
type Workers = { isOurPublisher: boolean; /** Azara's attester still has to look at it. */ waitsForUs: boolean; checkedBy: string | null };

/**
 * The two engines of one epoch. What is proved about the engine of today says nothing about the
 * one that has checked an older epoch, and nobody knows what the operators of other people run.
 */
export function enginesOf({ isOurPublisher, waitsForUs, checkedBy }: Workers, today: Verdict) {
  const hash = checkedBy ?? (waitsForUs ? today.engineSha256 : null);
  const verdict = [today, BUNDLED].find(({ engineSha256 }) => engineSha256 === hash) ?? NO_VERDICT;
  return { publisher: isOurPublisher ? "TypeScript" : null, attester: LANGUAGES[verdict.level], attesterLevel: verdict.level };
}
