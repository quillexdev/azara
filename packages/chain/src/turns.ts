// In which order a service does what others cause. Anybody can create distributors for next to
// nothing, so whatever money is waiting for comes first, and everybody else still gets a turn.
import type { Address } from "@azara/protocol";

/** A token that is no further behind than this is up to date after a few requests. */
const NEAR = 100_000n;
/** So many tokens with the most money are read one by one, so that no other token can slow them down. */
const ALONE = 20;
/** The others share their queries, however many there are. */
const TOGETHER = 500;

export type Candidate = {
  token: Address;
  /** Where to read on. Null for a token that nobody has started to read. */
  next: bigint | null;
  /** What waits for its holders, in parts that can be compared. */
  money: bigint;
};

/** What a service remembers about its tokens from one round to the next. */
export type TokenRounds = {
  round: number;
  /** Tokens whose shared query has failed. Each is read on its own until that works, so that it can't stop the others. */
  apart: Set<Address>;
};

const compare = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** Points between 0 and 2^32 that fall evenly, wherever one starts to count: multiples of the golden ratio. */
const pointOf = (round: number) => (BigInt(round) * 2_654_435_769n) % 2n ** 32n;

/**
 * Returns the tokens to read in this round, in groups that share their queries. All that are almost up
 * to date get their turn, because that takes only a moment and payouts wait for it. The history of any
 * other one can take hours. If all of them got a turn, each would take as long as all together, so only
 * two do: the one with the most money, and one of the rest. Over many rounds, each of those gets turns in
 * proportion to its money.
 */
export function takeTurns(candidates: readonly Candidate[], safeBlock: bigint, { round, apart }: TokenRounds): Address[][] {
  const isNear = ({ next }: Candidate) => next !== null && next + NEAR >= safeBlock;
  const byMoney = [...candidates].sort((a, b) => compare(b.money, a.money) || (a.token < b.token ? -1 : 1));
  const near = byMoney.filter(isNear).map(({ token }) => token);
  const [first, ...rest] = byMoney.filter((candidate) => !isNear(candidate));
  const far = [first, pickOne(rest, round)].flatMap((candidate) => (candidate === undefined ? [] : [candidate.token]));
  const others = near.slice(ALONE);
  const quiet = others.filter((token) => !apart.has(token));
  const groups = Array.from({ length: Math.ceil(quiet.length / TOGETHER) }, (_, i) => quiet.slice(i * TOGETHER, (i + 1) * TOGETHER));
  const failed = others.filter((token) => apart.has(token));
  const at = round % Math.max(failed.length, 1);
  const alone = (tokens: readonly Address[]) => tokens.map((token) => [token]);
  return [...alone(near.slice(0, ALONE)), ...alone(far), ...groups, ...alone([...failed.slice(at), ...failed.slice(0, at)])];
}

/** Those without money only get a turn while nobody has any. */
function pickOne(rest: readonly Candidate[], round: number): Candidate | undefined {
  const all = rest.reduce((sum, { money }) => sum + money, 0n);
  if (all === 0n) return rest[round % Math.max(rest.length, 1)];
  let left = (pointOf(round) * all) / 2n ** 32n;
  return rest.find(({ money }) => {
    if (left < money) return true;
    left -= money;
    return false;
  });
}

/** Who gets the next turn in a round that can run out of time. */
export class Rounds {
  #last = "";

  /**
   * Hands out turns until everybody had one, or until `signal` says that the time is over. Every other
   * turn goes to whoever has the most money among those that are left. The rest go around, and the next
   * round goes on behind the last of them, also when that one took all the time. So a stranger needs
   * more money than somebody else to come before them, and nobody waits forever.
   */
  *over<T extends { address: Address }>(items: readonly T[], moneyOf: (item: T) => bigint, signal: AbortSignal): Generator<T, void> {
    const byMoney = items.map((item) => ({ item, money: moneyOf(item) })).sort((a, b) => compare(b.money, a.money));
    const byAddress = [...items].sort((a, b) => (a.address < b.address ? -1 : 1));
    const start = Math.max(byAddress.findIndex(({ address }) => address > this.#last), 0);
    const richest = byMoney.map(({ item }) => item).values();
    const around = [...byAddress.slice(start), ...byAddress.slice(0, start)].values();
    const left = new Set(items);
    for (let turn = 0; left.size > 0 && !signal.aborted; turn++) {
      const isAround = turn % 2 === 1;
      const queue = isAround ? around : richest;
      let next = queue.next();
      while (next.done !== true && !left.has(next.value)) next = queue.next();
      if (next.done === true) return;
      left.delete(next.value);
      if (isAround) this.#last = next.value.address;
      yield next.value;
    }
  }
}
