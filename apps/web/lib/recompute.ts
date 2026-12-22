// Computes an epoch again in the visitor's browser, from the bytes of its ledger and nothing else.
// See docs/08 section 7.
//
//   const ledger = await api.ledger(dataHash, { signal, onProgress });
//   const result = await recompute(ledger, { signal, onProgress: (progress) => setShown(recomputeOf(progress)) });
//   setShown({ leaves: 1, tree: 1, isMatch: result.root === rootFromTheChain });
import { AzaraError } from "@azara/protocol";
import type { EpochResult, Hex, Progress } from "@azara/protocol";
import type { WorkerMessage } from "@/workers/recompute.worker.ts";

export type RecomputeOptions = {
  /** Stops the engine. The call then fails with the reason of the signal. */
  signal?: AbortSignal | undefined;
  /** The hash of the ledger, before anything is computed from it. */
  onHash?: (hash: Hex) => void;
  onProgress?: (progress: Progress) => void;
};

/** Fails with an AzaraError that names the rule which the ledger breaks. */
export function recompute(ledger: Uint8Array, { signal, onHash, onProgress }: RecomputeOptions = {}): Promise<EpochResult> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL("../workers/recompute.worker.ts", import.meta.url), { type: "module" });
    const stop = () => {
      worker.terminate();
      signal?.removeEventListener("abort", cancel);
    };
    const fail = (error: Error) => {
      stop();
      reject(error);
    };
    const cancel = () => {
      fail(signal?.reason as Error);
    };
    signal?.addEventListener("abort", cancel);

    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if ("hash" in data) {
        onHash?.(data.hash);
      } else if ("progress" in data) {
        onProgress?.(data.progress);
      } else if ("refused" in data) {
        fail(new AzaraError(data.refused));
      } else {
        stop();
        resolve(data.result);
      }
    };
    worker.onerror = ({ message }) => {
      fail(new Error(`the engine stopped: ${message}`));
    };
    worker.postMessage(ledger);
  });
}
