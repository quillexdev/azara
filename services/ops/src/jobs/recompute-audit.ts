// Does what the page of every epoch offers to its visitors: downloads the ledger from the public
// API, computes it again, and compares the result with the contract.
import { readEpoch } from "@azara/chain/distributor";
import { chainHead, epochs } from "@azara/db/schema";
import { AzaraError, computeEpoch, hashLedger, readLedgerHeader } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import { and, eq, lte, or, sql } from "drizzle-orm";
import type { Ops } from "../autopilot/context.ts";
import type { Job } from "./runs.ts";

const EPOCHS = 5;
const DOWNLOAD_MS = 2 * 60_000;

type Candidate = { distributor: Address; id: number };

export function createRecomputeAudit({ db, client, env, config, operators, alert }: Pick<Ops, "db" | "client" | "env" | "config" | "operators" | "alert">): Job {
  /** Epochs that somebody could claim from, chosen at random. Only our own, because others may keep their ledgers elsewhere. */
  const choose = async (): Promise<Candidate[]> => {
    const hasOpened = or(
      eq(epochs.status, "closed"),
      and(eq(epochs.status, "review"), lte(epochs.claimableAt, sql`(select ${chainHead.latestTime} from ${chainHead})`)),
    );
    return await db
      .select({ distributor: epochs.distributor, id: epochs.id })
      .from(epochs)
      .where(and(eq(epochs.publisher, operators.publisher), hasOpened))
      .orderBy(sql`random()`)
      .limit(EPOCHS);
  };

  /** What doesn't match. Null when everything does. An API or RPC that is down makes the whole run fail instead. */
  const audit = async ({ distributor, id }: Candidate, signal: AbortSignal): Promise<string | null> => {
    const onChain = await readEpoch(client, distributor, BigInt(id));
    if (onChain === null) return "the contract doesn't know this epoch";
    const response = await fetch(`${env.PUBLIC_API_URL}/v1/ledgers/${onChain.dataHash}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(DOWNLOAD_MS)]),
    });
    if (!response.ok) throw new Error(`the API answered with ${response.status} for the ledger of epoch ${id} of ${distributor}`);
    const ledger = new Uint8Array(await response.arrayBuffer());
    if (hashLedger(ledger) !== onChain.dataHash) return "the ledger has another hash";
    try {
      const header = readLedgerHeader(ledger);
      if (header.distributor !== distributor || header.epochId !== onChain.id || header.chainId !== BigInt(config.chainId)) return "the ledger is about another epoch";
      const { root, total } = computeEpoch(ledger);
      if (root !== onChain.root) return `the root is ${root}, not ${onChain.root}`;
      return total === onChain.total ? null : `the total is ${total}, not ${onChain.total}`;
    } catch (error) {
      if (error instanceof AzaraError) return `the engine refuses the ledger with ${error.code}`;
      throw error;
    }
  };

  return {
    name: "recompute-audit", limitMs: 15 * 60_000,
    run: async (signal) => {
      const chosen = await choose();
      if (chosen.length === 0) return null;
      const problems: string[] = [];
      for (const epoch of chosen) {
        const problem = await audit(epoch, signal);
        if (problem === null) continue;
        const what = `epoch ${epoch.id} of ${epoch.distributor}`;
        problems.push(`${what}: ${problem}`);
        alert("RECOMPUTE_MISMATCH", `${what} can't be recomputed: ${problem}`, {}, what);
      }
      // The status page adds these two numbers up over all runs.
      return {
        passed: problems.length === 0,
        summary: { checks: chosen.length, matches: chosen.length - problems.length, epochs: chosen.map(({ distributor, id }) => `${distributor}:${id}`), problems },
      };
    },
  };
}
