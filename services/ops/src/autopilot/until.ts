// Waiting for something that another program or the chain does.
import { pause } from "@azara/shared";
import { explain, NeedsAgent } from "./steps.ts";

export type Waiting = {
  /** Gets every new reason, as a sentence for /launch. */
  note: (message: string) => Promise<void>;
  signal: AbortSignal;
  everyMs: number;
  /** After this long, the last reason becomes an error. */
  limitMs: number;
};

/**
 * Asks until there is an answer. A text is no answer, it says why there is none yet. A question
 * that fails is one more reason to wait, because every RPC and every service is away at times.
 */
export async function until<T extends object>(ask: () => Promise<T | string>, { note, signal, everyMs, limitMs }: Waiting): Promise<T> {
  const deadline = Date.now() + limitMs;
  let last: string | null = null;
  for (;;) {
    const answer = await ask().catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof NeedsAgent) throw error;
      return `Trying again after a problem: ${explain(error)}`;
    });
    if (typeof answer !== "string") return answer;
    if (Date.now() > deadline) throw new Error(`This took too long. ${answer}`);
    if (answer !== last) await note(answer);
    last = answer;
    await pause(everyMs, signal);
    signal.throwIfAborted();
  }
}
