"use client";

import { useCallback, useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { Branch } from "@/components/branch/branch.ts";
import { BranchView } from "@/components/branch/branch-view.tsx";
import { Plate } from "@/components/branch/plate.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Link } from "@/components/ui/link.tsx";
import { cx } from "@/lib/classes.ts";
import { settings } from "@/lib/config.ts";
import { countOf } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import { MOST_BYTES } from "@/lib/recompute/limits.ts";
import type { Facts } from "@/lib/recompute/run.ts";
import type { EpochRef } from "@/lib/recompute/target.ts";
import { useWallet } from "@/lib/wallet.ts";
import { drawnOf } from "./marks.ts";
import { RecomputeError, RecomputeResult, TooLarge } from "./recompute-result.tsx";
import { RecomputeSteps } from "./recompute-steps.tsx";
import { StopButton } from "./stop-button.tsx";
import { useInSight } from "./use-in-sight.ts";
import { useRecompute } from "./use-recompute.ts";

type Props = {
  epoch: EpochRef;
  facts: Facts;
  /** How many payouts the API says there are. */
  recipients: number;
  /** Null when Azara doesn't know the payouts. */
  branch: Branch | null;
  /** The link asks for it. Somebody pressed the button before this script had loaded. */
  startsNow: boolean;
  /** Says why there is no ledger. It takes the place of the button. */
  children: ReactNode;
};

/** The drawing of an epoch next to the recompute that makes it grow. */
export function EpochRecompute({ epoch, facts, recipients, branch, startsNow, children }: Props) {
  const { address: visitor } = useWallet();
  const { state, start, stop } = useRecompute();
  const { steps, result, follow } = useInSight(state);
  const begin = useCallback(() => {
    void start({ epoch, file: null, describe: () => Promise.resolve(facts) });
  }, [start, epoch, facts]);
  const press = () => {
    follow();
    begin();
  };

  const hasBegun = useRef(false);
  useEffect(() => {
    if (!startsNow || hasBegun.current) return undefined;
    const timer = setTimeout(() => {
      hasBegun.current = true;
      begin();
    });
    return () => {
      clearTimeout(timer);
    };
  }, [startsNow, begin]);

  const { ledgerBytes } = facts;
  const isRunning = state.phase === "running";
  return (
    <section aria-labelledby="recompute" className={cx("grid grid-cols-1 items-start gap-12", branch !== null && "lg:grid-cols-2")}>
      {branch !== null && (
        <Plate label={<p className="max-w-measure text-15 text-muted">{drawnText(recipients, branch.leaves.length)}</p>}>
          <BranchView branch={branch} recompute={drawnOf(state)} visitor={visitor} />
        </Plate>
      )}
      <div className="grid grid-cols-1 gap-6">
        <h2 className="text-28" id="recompute">
          Recompute this epoch
        </h2>
        {ledgerBytes === null ? (
          children
        ) : ledgerBytes > MOST_BYTES ? (
          <TooLarge bytes={ledgerBytes} epoch={epoch} />
        ) : (
          <>
            <Explanation source="Only the ledger comes from Azara" />
            <form
              className="flex flex-wrap gap-3"
              method="get"
              onSubmit={(event) => {
                event.preventDefault();
                press();
              }}
            >
              <input name="recompute" type="hidden" value="1" />
              <Button isLoading={isRunning} type="submit" variant={state.phase === "done" ? "secondary" : "primary"}>
                {state.phase === "done" ? "Recompute again" : "Recompute"}
              </Button>
              {isRunning && <StopButton onStop={stop} />}
            </form>
            <NoScript />
            <RecomputeSteps expected={{ bytes: ledgerBytes, payouts: recipients }} ref={steps} state={state} />
            {state.phase === "done" && <RecomputeResult isFile={false} outcome={state.outcome} ref={result} />}
            {state.phase === "failed" && <RecomputeError explanation={{ ...state.explanation, action: "retry" }} onRetry={press} ref={result} />}
          </>
        )}
      </div>
    </section>
  );
}

function drawnText(recipients: number, drawn: number): string {
  if (recipients <= drawn) return "The table below lists every payout.";
  return `The ${countOf(drawn, "largest payout is a leaf", "largest payouts are leaves")}. The table below lists all of them.`;
}

/** Whoever doubts Azara wants to know which answers come from it. `source` says where the ledger comes from. */
export function Explanation({ source }: { source: string }) {
  return (
    <p className="max-w-measure">
      Your browser reads the root and the hash of the ledger from the chain, through{" "}
      <span className="wrap-anywhere">{new URL(settings.rpcUrl).host}</span> and not from Azara. {source}, and it has to match that hash.
    </p>
  );
}

export function NoScript() {
  return (
    <noscript>
      <p className="max-w-measure">
        Recomputing in the browser needs JavaScript. Without it, use the{" "}
        <Link className="text-link" href={to("/docs/recompute-from-the-command-line")}>
          command line
        </Link>
        .
      </p>
    </noscript>
  );
}
