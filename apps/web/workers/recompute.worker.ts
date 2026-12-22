// Runs the engine away from the page, which keeps responding meanwhile. Pages use it through
// lib/recompute.ts.
import { AzaraError, computeEpoch, hashLedger } from "@azara/protocol";
import type { EpochResult, Hex, Progress } from "@azara/protocol";
import type { ErrorCode } from "@azara/protocol/errors";

/** The hash always comes first, also for a file that the engine then refuses. */
export type WorkerMessage = { hash: Hex } | { progress: Progress } | { result: EpochResult } | { refused: ErrorCode };

const post = (message: WorkerMessage) => {
  self.postMessage(message);
};

self.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
  try {
    post({ hash: hashLedger(data) });
    const result = computeEpoch(data, (progress) => {
      post({ progress });
    });
    post({ result });
  } catch (error) {
    // The class of an error doesn't survive the way to the page, so its code travels alone.
    // Anything else ends up in the `onerror` of the page.
    if (!(error instanceof AzaraError)) throw error;
    post({ refused: error.code });
  }
};
