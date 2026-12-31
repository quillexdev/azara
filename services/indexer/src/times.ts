/**
 * Finds out when each of these blocks was made. They have to be in the order of the chain, where time never goes
 * back. So the blocks between two with the same time have it as well, and only the first and the last one of each
 * second have to be asked for. Which ones these are is a guess, from how many blocks a second has on average.
 * A wrong one costs a few more requests, but never leads to a wrong time.
 */
export async function timesOf(blocks: readonly bigint[], ask: (block: bigint) => Promise<bigint>): Promise<Map<bigint, bigint>> {
  const times = new Map<bigint, bigint>();
  const timeOf = async (block: bigint): Promise<bigint> => {
    const time = times.get(block) ?? (await ask(block));
    times.set(block, time);
    return time;
  };
  const isFrom = async (time: bigint, block: bigint | undefined) => block !== undefined && (await timeOf(block)) === time;

  const [first, last] = [blocks[0], blocks.at(-1)];
  if (first === undefined || last === undefined) return times;
  const [count, seconds] = [last - first + 1n, (await timeOf(last)) - (await timeOf(first)) + 1n];
  let [rest, block] = [blocks, first];
  let begin = first; // of the second that this block is in, as far as anybody can tell
  for (;;) {
    const time = await timeOf(block);
    const end = begin + count / seconds;
    let size = Math.max(1, rest.filter((other) => other < end).length);
    while (await isFrom(time, rest[size])) size += 1;
    while (!(await isFrom(time, rest[size - 1]))) size -= 1;
    const [same, next] = [rest.slice(0, size), rest[size]];
    for (const other of same) times.set(other, time);
    if (next === undefined) return times;
    // The next second begins behind the blocks of this one, and not after the first block of its own.
    const earliest = (same.at(-1) ?? block) + 1n;
    const guess = begin + (count * ((await timeOf(next)) - time)) / seconds;
    begin = guess < earliest ? earliest : guess > next ? next : guess;
    [rest, block] = [rest.slice(size), next];
  }
}
