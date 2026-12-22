// Follows the chain for all scenarios at once. Many of them wait at the same time, and this reads
// everything that they wait for in one round, because a public RPC allows few requests.
import { readDistributor } from "@azara/chain/distributor";
import type { DistributorState } from "@azara/chain/distributor";
import type { Address } from "@azara/protocol";
import { pause } from "@azara/shared";
import type { Logger } from "@azara/shared";
import { newestBlock, patiently } from "./wallets.ts";
import type { Link } from "./wallets.ts";

type Waiter = {
  /** Null when only the time matters. */
  distributor: Address | null;
  /** What it waits for, and what it saw last, for the message when it never happens. */
  what: string;
  seen: string;
  deadline: number;
  /** Returns whether the wait is over. */
  look: (now: bigint, state: DistributorState | undefined) => boolean;
  fail: (error: Error) => void;
};

export type WatchOptions = {
  link: Link;
  /** The pause between two rounds. */
  everyMs: number;
  /** How long to wait for anything that doesn't say so itself. */
  patienceSeconds: number;
  log: Logger;
};

export class Watch {
  readonly #options: WatchOptions;
  readonly #waiters = new Set<Waiter>();
  #isWorking = false;

  constructor(options: WatchOptions) {
    this.#options = options;
  }

  /** Waits until `test` finds something in the state of a distributor. `now` is the time of the newest block. */
  until<Found>(
    distributor: Address, what: string, test: (state: DistributorState, now: bigint) => Found | false | null, seconds = this.#options.patienceSeconds,
  ): Promise<Found> {
    return this.#wait(distributor, what, seconds, (now, state) => (state === undefined ? null : test(state, now)));
  }

  /** Waits for a block of this time or later, and returns its time. */
  async untilTime(time: bigint): Promise<bigint> {
    const { link, patienceSeconds } = this.#options;
    const { timestamp } = await patiently(link.signal, () => newestBlock(link));
    if (timestamp >= time) return timestamp;
    return await this.#wait(null, `the time is ${time}`, Number(time - timestamp) + patienceSeconds, (now) => now >= time && now);
  }

  #wait<Found>(
    distributor: Address | null, what: string, seconds: number, test: (now: bigint, state: DistributorState | undefined) => Found | false | null,
  ): Promise<Found> {
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        distributor, what, seen: "nothing", deadline: Date.now() + seconds * 1_000, fail: reject,
        look: (now, state) => {
          const found = test(now, state);
          if (state !== undefined) waiter.seen = describe(state);
          if (found === null || found === false) return false;
          resolve(found);
          return true;
        },
      };
      this.#waiters.add(waiter);
      if (!this.#isWorking) void this.#work();
    });
  }

  /** Goes on for as long as anybody waits. */
  async #work(): Promise<void> {
    const { link, everyMs, log } = this.#options;
    const { signal } = link;
    this.#isWorking = true;
    while (this.#waiters.size > 0) {
      await this.#round(link).catch((error: unknown) => {
        log.warn({ err: error }, "could not look at the chain");
      });
      for (const waiter of this.#waiters) {
        const { distributor, what, seen, deadline } = waiter;
        if (signal.aborted) this.#end(waiter, signal.reason as Error);
        else if (Date.now() > deadline) this.#end(waiter, new Error(`it never happened that ${what}. ${distributor ?? "The chain"} last showed ${seen}`));
      }
      if (this.#waiters.size > 0) await pause(everyMs, signal);
    }
    this.#isWorking = false;
  }

  #end(waiter: Waiter, error: Error): void {
    this.#waiters.delete(waiter);
    waiter.fail(error);
  }

  async #round(link: Link): Promise<void> {
    const { number, timestamp } = await newestBlock(link);
    const addresses = [...new Set([...this.#waiters].flatMap(({ distributor }) => distributor ?? []))];
    // One that this server of the RPC doesn't know yet must not stop the others.
    const states = await Promise.allSettled(addresses.map((address) => readDistributor(link.client, address, number)));
    const known = new Map(states.flatMap((state) => (state.status === "fulfilled" ? [[state.value.address, state.value] as const] : [])));
    for (const waiter of this.#waiters) {
      try {
        const state = waiter.distributor === null ? undefined : known.get(waiter.distributor);
        if (waiter.look(timestamp, state)) this.#waiters.delete(waiter);
      } catch (error) {
        this.#end(waiter, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
}

function describe({ last, available, nextPeriodStart }: DistributorState): string {
  const epoch = last === null ? "no epoch" : `epoch ${last.id} as ${last.status}`;
  return `${epoch}, ${available} available and ${nextPeriodStart} as the start of the next period`;
}
