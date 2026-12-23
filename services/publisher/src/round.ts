// The order in which the publisher does its work. Everything it sends goes through one
// outbox, one transaction after the other.
import { blockTime } from "@azara/chain/blocks";
import { Rounds } from "@azara/chain/turns";
import { checkLag, createWatch, reasonOf } from "@azara/shared";
import { publishRound } from "./submit.ts";
import type { Publisher } from "./submit.ts";
import { checkCancellations, checkProposals, closeEnded, releaseSplitters, removeReplaced } from "./upkeep.ts";
import type { Strangers } from "./upkeep.ts";

/**
 * Returns the work of one round. Two rounds must never run at the same time, because both
 * would take the same nonce. A splitter is emptied at most once every `slotSeconds`.
 */
export function createRound(
  context: Publisher,
  { slotSeconds }: { slotSeconds: bigint },
): (signal: AbortSignal) => Promise<{ served: number } | null> {
  const { client, outbox, space, log, alert } = context;
  const strangers: Strangers = { later: new Map(), readAgain: new Set() };
  const rounds = new Rounds();
  const releases = new Rounds();
  const watch = createWatch(alert, "TASK_FAILING");
  let lastSlot: bigint | null = null;
  return async (signal) => {
    const latest = await blockTime(client, "latest");
    await checkLag(context, latest.timestamp);
    await closeEnded(context, latest.timestamp);
    await removeReplaced(context);
    await checkProposals(context, strangers, latest, signal);
    await checkCancellations(context, latest.timestamp);
    const slot = latest.timestamp / slotSeconds;
    if (slot !== lastSlot) {
      await space.look(alert);
      try {
        await releaseSplitters(context, releases, slot, signal);
        lastSlot = slot;
        watch.worked("splitters");
      } catch (error) {
        if (signal.aborted) throw error;
        // The next round tries again. Epochs and cancellations don't wait for that.
        log.warn({ err: error }, "could not empty the splitters");
        watch.failed("splitters", "the splitters could not be emptied for minutes, so any money in them waits", { reason: reasonOf(error) });
      }
    }
    // Money from a splitter has to arrive before the next epoch counts what there is.
    if (!(await outbox.pump(signal))) return null;
    return { served: await publishRound(context, rounds, signal) };
  };
}
