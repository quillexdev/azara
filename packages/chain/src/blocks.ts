import { AzaraError } from "@azara/protocol/errors";
import type { PublicClient } from "viem";

export type BlockTime = { number: bigint; timestamp: bigint };

/**
 * How to tell that a block can no longer change. `tag` trusts the RPC's `safe`
 * tag. `age` is for an RPC without that tag and takes the newest block that is at
 * least `seconds` older than the latest one.
 */
export type SafeMode = { kind: "tag" } | { kind: "age"; seconds: bigint };

export async function blockTime(client: PublicClient, block: bigint | "latest" | "safe"): Promise<BlockTime> {
  const { number, timestamp } =
    typeof block === "bigint"
      ? await client.getBlock({ blockNumber: block })
      : await client.getBlock({ blockTag: block });
  return { number, timestamp };
}

const MOST_REMEMBERED = 5_000;

/**
 * Finds blocks by their time. It remembers the final ones that it has seen, so another search
 * nearby is short. Hundreds of periods can end at the same moment.
 */
export class BlockFinder {
  readonly #client: PublicClient;
  /** Final blocks, in chain order. */
  #known: BlockTime[] = [];
  #final = -1n;

  constructor(client: PublicClient) {
    this.#client = client;
  }

  /** Says that no block up to this one can change any more. */
  settle(safe: BlockTime): void {
    if (safe.number <= this.#final) return;
    this.#final = safe.number;
    this.#remember(safe);
  }

  /** Looks at every block again from now on, for when an answer may have been wrong. */
  forget(): void {
    this.#known = [];
    this.#final = -1n;
  }

  /**
   * The first block with a timestamp at or after `timestamp`. Throws BLOCK_NOT_FOUND when there is
   * none yet. With `within`, any block that is less than so many seconds earlier will do.
   */
  async firstAtOrAfter(timestamp: bigint, { within = 0n } = {}): Promise<bigint> {
    const next = this.#known.findIndex((block) => block.timestamp >= timestamp);
    let low = this.#known.at(next === -1 ? -1 : next - 1);
    if (next === 0) low = undefined;
    if (low !== undefined && timestamp - low.timestamp < within) return low.number;
    let high = this.#known[next];
    if (high === undefined) {
      high = await blockTime(this.#client, "latest");
      if (high.timestamp < timestamp) {
        throw new AzaraError("BLOCK_NOT_FOUND", `no block has reached timestamp ${timestamp} yet`);
      }
    }
    low ??= await this.#look(0n);
    if (low.timestamp >= timestamp) return low.number;

    // From here on, low is before `timestamp` and high is not. Blocks arrive at a
    // steady pace, so a guess by time lands close. Every other step halves the range
    // instead, which keeps the search short even if the pace has changed.
    for (let step = 0; high.number - low.number > 1n; step++) {
      const span = high.number - low.number;
      const guess =
        step % 2 === 0
          ? low.number + ((timestamp - low.timestamp) * span) / (high.timestamp - low.timestamp)
          : low.number + span / 2n;
      const inside = guess <= low.number ? low.number + 1n : guess >= high.number ? high.number - 1n : guess;
      const found = await this.#look(inside);
      if (found.timestamp >= timestamp) high = found;
      else low = found;
      if (timestamp - low.timestamp < within) return low.number;
    }
    return high.number;
  }

  async #look(number: bigint): Promise<BlockTime> {
    const block = await blockTime(this.#client, number);
    if (number <= this.#final) this.#remember(block);
    return block;
  }

  #remember(block: BlockTime): void {
    if (this.#known.length >= MOST_REMEMBERED) this.#known = [];
    const at = this.#known.findIndex(({ number }) => number >= block.number);
    if (at === -1) this.#known.push(block);
    else this.#known.splice(at, this.#known[at]?.number === block.number ? 1 : 0, block);
  }
}

/** One search on its own. See `BlockFinder.firstAtOrAfter`. */
export function firstBlockAtOrAfter(client: PublicClient, timestamp: bigint, options: { within?: bigint } = {}): Promise<bigint> {
  return new BlockFinder(client).firstAtOrAfter(timestamp, options);
}

/** The newest block that is final enough to compute an epoch from. */
export async function safeBlock(client: PublicClient, mode: SafeMode): Promise<BlockTime> {
  if (mode.kind === "tag") return await blockTime(client, "safe");
  const latest = await blockTime(client, "latest");
  if (mode.seconds <= 0n) return latest;
  const firstTooNew = await firstBlockAtOrAfter(client, latest.timestamp - mode.seconds + 1n);
  if (firstTooNew === 0n) {
    throw new AzaraError("BLOCK_NOT_FOUND", `no block is ${mode.seconds} seconds old yet`);
  }
  return await blockTime(client, firstTooNew - 1n);
}
