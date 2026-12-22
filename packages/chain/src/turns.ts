// In which order one RPC reads the transfers of many tokens.
import type { Address } from "@azara/protocol";

/** A token that is no further behind than this is up to date after a few requests. */
const NEAR = 100_000n;

export type Candidate = {
  token: Address;
  /** Where to read on. Null for a token that nobody has started to read. */
  next: bigint | null;
  /** The heavier a token, the sooner its history is read. */
  weight: bigint;
};

const compare = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Tokens that are almost up to date come first, because each takes only a moment and payouts
 * wait for it. The history of any other one can take hours. If all of them got a turn, each
 * would take as long as all together, so only two do: the heaviest, and one of the rest, which
 * changes with every round so that none waits forever.
 */
export function takeTurns(candidates: readonly Candidate[], safeBlock: bigint, round: number): Address[] {
  const isNear = ({ next }: Candidate) => (next ?? 0n) + NEAR >= safeBlock;
  const near = candidates.filter(isNear);
  const [heaviest, ...rest] = candidates
    .filter((candidate) => !isNear(candidate))
    .sort((a, b) => compare(b.weight, a.weight) || (a.token < b.token ? -1 : 1));
  const other = rest[round % Math.max(rest.length, 1)];
  return [...near, heaviest, other].flatMap((candidate) => (candidate === undefined ? [] : [candidate.token]));
}
