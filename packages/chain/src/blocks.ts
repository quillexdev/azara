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

/**
 * The first block with a timestamp at or after `timestamp`. Throws BLOCK_NOT_FOUND when there is
 * none yet. With `within`, any block that is less than so many seconds earlier will do.
 */
export async function firstBlockAtOrAfter(client: PublicClient, timestamp: bigint, { within = 0n } = {}): Promise<bigint> {
  let high = await blockTime(client, "latest");
  if (high.timestamp < timestamp) {
    throw new AzaraError("BLOCK_NOT_FOUND", `no block has reached timestamp ${timestamp} yet`);
  }
  let low = await blockTime(client, 0n);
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
    const found = await blockTime(client, inside);
    if (found.timestamp >= timestamp) high = found;
    else low = found;
    if (timestamp - low.timestamp < within) return low.number;
  }
  return high.number;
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
