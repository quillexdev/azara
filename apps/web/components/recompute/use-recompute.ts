"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { explainError } from "@/lib/errors.ts";
import type { Job, Report } from "@/lib/recompute/run.ts";
import type { RecomputeState } from "./marks.ts";

/** One recompute at a time. It stops when somebody presses stop, starts another one or leaves the page. */
export function useRecompute() {
  const [state, setState] = useState<RecomputeState>({ phase: "idle" });
  const running = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      running.current?.abort();
    },
    [],
  );

  const start = useCallback(async (job: Job) => {
    running.current?.abort();
    const own = new AbortController();
    running.current = own;
    const isFile = job.file !== null;
    let report: Report | null = null;
    // What arrives late from a recompute that was stopped must not cover up the next one.
    const show = (next: RecomputeState) => {
      if (!own.signal.aborted) setState(next);
    };
    show({ phase: "running", isFile, report });
    try {
      const { recomputeEpoch } = await import("@/lib/recompute/run.ts");
      const outcome = await recomputeEpoch(job, {
        signal: own.signal,
        onReport: (latest) => {
          report = latest;
          show({ phase: "running", isFile, report });
        },
      });
      show({ phase: "done", isFile, report, outcome });
    } catch (error) {
      if (own.signal.aborted) return;
      console.error("the recompute failed:", error);
      show({ phase: "failed", isFile, report, explanation: explainError(error) });
    }
  }, []);

  const stop = useCallback(() => {
    running.current?.abort();
    setState({ phase: "idle" });
  }, []);

  return { state, start, stop };
}
