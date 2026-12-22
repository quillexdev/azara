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
  level: "rust", engineSha256: "unknown", sourceCommit: "unknown", rattleCommit: null, axioms: [], provedAt: null, properties: [],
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

/** The names of the two engines. The publisher's is the first. */
export function enginesOf(attesterLevel: EngineLevel) {
  return { publisher: "TypeScript", attester: attesterLevel === "rust" ? "Rust" : "Rattle", attesterLevel };
}
