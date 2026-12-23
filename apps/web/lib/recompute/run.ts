// Recomputes one epoch from the first question to the last hash. See docs/08 section 7.
//
// Root and hash come from the chain. The ledger comes from Azara, or from a file of the visitor, and
// counts for nothing until it has been compared with them. Pages load this file once somebody asks
// for a recompute, because it brings viem along.
import { AzaraError, readLedgerHeader } from "@azara/protocol";
import type { EpochResult, Hex, LedgerHeader } from "@azara/protocol";
import type { Asset, EpochState } from "@azara/protocol/api";
import type { ErrorCode } from "@azara/protocol/errors";
import { recomputeOf } from "@/components/branch/branch.ts";
import type { Recompute } from "@/components/branch/branch.ts";
import { api } from "../api.ts";
import type { Api } from "../api.ts";
import { publicClient } from "../chain.ts";
import type { ChainClient } from "../chain.ts";
import { settings } from "../config.ts";
import { CHAIN_SILENT, WalletError } from "../errors.ts";
import { recompute } from "../recompute.ts";
import { compare, isMatch } from "./compare.ts";
import type { Comparison, Computed } from "./compare.ts";
import { MOST_BYTES } from "./limits.ts";
import { readOnChain } from "./on-chain.ts";
import type { Lookup } from "./on-chain.ts";
import { readEpochId } from "./target.ts";
import type { EpochRef } from "./target.ts";

/** What Azara's API says about an epoch. It helps to find things and to name amounts. Nothing is compared with it. */
export type Facts = {
  proposeTx: Hex;
  asset: Asset;
  /** The token whose holders get paid. Null for a fixed list, and when it isn't known. */
  token: Asset | null;
  ledgerBytes: number | null;
};

export type Job = {
  /** Null when there is only a file. Then its header names the epoch. */
  epoch: EpochRef | null;
  /** Without a file of the visitor, the ledger comes from Azara. */
  file: Blob | null;
  /** Null when the API can't say anything. */
  describe: (epoch: EpochRef, signal: AbortSignal) => Promise<Facts | null>;
};

export type Step = "chain" | "ledger" | "hash" | "compute" | "tree";

export type Report = {
  step: Step;
  /** From 0 to 1. Null while nobody can tell. */
  part: number | null;
  /** The size of the ledger, as soon as it is known. */
  bytes: number | null;
  /** How many payouts there should be, as soon as the chain has said it. */
  payouts: number | null;
  /** For the drawing of the epoch. */
  drawn: Recompute;
};

/** Why there is nothing to compare with. */
export type Missing = Extract<Lookup, string> | "other-chain";

export type Computation = {
  kind: "computed";
  epoch: EpochRef;
  facts: Facts | null;
  ledger: Uint8Array;
  computed: Computed;
  /** The rule of the format that the file breaks. Then nothing could be computed. */
  refused: ErrorCode | null;
  /** How long the engine took. */
  milliseconds: number;
} & (
  | { comparisons: Comparison[]; missing: null; isMatch: boolean; status: EpochState }
  | { comparisons: null; missing: Missing; isMatch: null; status: null }
);

export type Outcome =
  | Computation
  | { kind: "missing"; epoch: EpochRef; missing: Missing }
  | { kind: "too-large"; epoch: EpochRef; bytes: number }
  | { kind: "not-a-ledger" };

export type Watch = { signal: AbortSignal; onReport: (report: Report) => void };
export type Tools = { client: ChainClient; ledger: Api["ledger"]; recompute: typeof recompute };

const TOOLS: Tools = { client: publicClient, ledger: api.ledger, recompute };
const NOTHING_DRAWN: Recompute = { leaves: 0, tree: 0, isMatch: null };

/** Fails when the chain, the server or the engine gives no answer. A wrong answer is an outcome. */
export async function recomputeEpoch({ epoch, file, describe }: Job, { signal, onReport }: Watch, tools: Tools = TOOLS): Promise<Outcome> {
  const known: Pick<Report, "bytes" | "payouts"> = { bytes: file?.size ?? null, payouts: null };
  const report = (step: Step, part: number | null = null, drawn = NOTHING_DRAWN) => {
    onReport({ step, part, drawn, ...known });
  };

  let ledger: Uint8Array | null = null;
  let header: LedgerHeader | null = null;
  if (file !== null) {
    report("ledger");
    header = readHeader(await bytesOf(file.slice(0, HEADER_BYTES)));
  }
  const target = epoch ?? (header === null ? null : targetOf(header));
  if (target === null) return { kind: "not-a-ledger" };
  if (file !== null) {
    if (file.size > MOST_BYTES) return { kind: "too-large", epoch: target, bytes: file.size };
    ledger = await bytesOf(file);
  }
  signal.throwIfAborted();

  report("chain");
  const isElsewhere = epoch === null && header?.chainId !== BigInt(settings.chainId);
  const facts = isElsewhere ? null : await describe(target, signal);
  signal.throwIfAborted();
  const lookup = isElsewhere ? "other-chain" : await lookUp(tools.client, target, facts?.proposeTx ?? null);
  signal.throwIfAborted();

  if (typeof lookup !== "string") known.payouts = lookup.recipients;
  if (ledger === null) {
    if (typeof lookup === "string") return { kind: "missing", epoch: target, missing: lookup };
    const size = facts?.ledgerBytes ?? 0;
    known.bytes = facts?.ledgerBytes ?? null;
    report("ledger");
    if (size > MOST_BYTES) return { kind: "too-large", epoch: target, bytes: size };
    const arrived = await download(tools.ledger, lookup.dataHash, signal, (received) => {
      report("ledger", size === 0 ? null : Math.min(1, received / size));
    });
    if (typeof arrived === "number") return { kind: "too-large", epoch: target, bytes: arrived };
    ledger = arrived;
    header = readHeader(ledger.subarray(0, HEADER_BYTES));
    known.bytes = ledger.length;
  }

  report("hash");
  const startedAt = performance.now();
  const { hash, result, refused } = await compute(tools.recompute, ledger, signal, report);
  const milliseconds = performance.now() - startedAt;
  const computed: Computed = result === null || header === null ? { hash, header: null, result: null } : { hash, header, result };
  const outcome = { kind: "computed", epoch: target, facts, ledger, computed, refused, milliseconds } as const;
  if (typeof lookup === "string") return { ...outcome, comparisons: null, missing: lookup, isMatch: null, status: null };
  const comparisons = compare(target, settings.chainId, lookup, computed);
  return { ...outcome, comparisons, missing: null, isMatch: isMatch(comparisons, computed), status: lookup.status };
}

/** The header stands in the first lines, so nobody has to go through the whole file for it. */
const HEADER_BYTES = 2_048;
const NEWLINE = 0x0a;

const bytesOf = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

/** Null when this isn't how a ledger starts. */
function readHeader(start: Uint8Array): LedgerHeader | null {
  try {
    return readLedgerHeader(start.subarray(0, start.lastIndexOf(NEWLINE) + 1));
  } catch (error) {
    if (error instanceof AzaraError) return null;
    throw error;
  }
}

/** Epochs count from one, so an ID that no link could have belongs to no epoch either. */
function targetOf({ distributor, epochId }: LedgerHeader): EpochRef {
  return { distributor, id: readEpochId(String(epochId)) ?? 0 };
}

async function lookUp(client: ChainClient, epoch: EpochRef, proposeTx: Hex | null): Promise<Lookup> {
  try {
    return await readOnChain(client, epoch, proposeTx);
  } catch (error) {
    throw new WalletError({ text: CHAIN_SILENT, action: "retry" }, null, { cause: error });
  }
}

/** The ledger, or how much of it had arrived when it became too large. A server can send more than it has announced. */
async function download(
  load: Api["ledger"], dataHash: Hex, signal: AbortSignal, onProgress: (received: number) => void,
): Promise<Uint8Array | number> {
  const full = new AbortController();
  let size = 0;
  try {
    return await load(dataHash, {
      signal: AbortSignal.any([signal, full.signal]),
      onProgress: (received) => {
        size = received;
        if (received > MOST_BYTES) full.abort();
        else onProgress(received);
      },
    });
  } catch (error) {
    if (full.signal.aborted && !signal.aborted) return size;
    throw error;
  }
}

type Work = { hash: Hex; result: EpochResult; refused: null } | { hash: Hex; result: null; refused: ErrorCode };

async function compute(
  engine: typeof recompute, ledger: Uint8Array, signal: AbortSignal, report: (step: Step, part: number | null, drawn: Recompute) => void,
): Promise<Work> {
  const seen: { hash: Hex | null } = { hash: null };
  try {
    const result = await engine(ledger, {
      signal,
      onHash: (hash) => {
        seen.hash = hash;
        report("compute", 0, NOTHING_DRAWN);
      },
      onProgress: (progress) => {
        const drawn = recomputeOf(progress);
        const read = progress.stage === "parse" ? progress.done / progress.of : 1;
        // Reading the lines and hashing the leaves count as one half each.
        if (progress.stage === "tree") report("tree", drawn.tree, drawn);
        else report("compute", (read + drawn.leaves) / 2, drawn);
      },
    });
    return { hash: result.dataHash, result, refused: null };
  } catch (error) {
    if (!(error instanceof AzaraError) || seen.hash === null) throw error;
    return { hash: seen.hash, result: null, refused: error.code };
  }
}
