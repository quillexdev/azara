"use client";

import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Field, FileInput, focusFirstError, Input } from "@/components/ui/field.tsx";
import { Link } from "@/components/ui/link.tsx";
import { shortAddress } from "@/lib/address.ts";
import { bytesText } from "@/lib/format.ts";
import { epochPage, verifyPage } from "@/lib/pages.ts";
import type { Job, Outcome } from "@/lib/recompute/run.ts";
import { readTarget } from "@/lib/recompute/target.ts";
import { Explanation, NoScript } from "./epoch-recompute.tsx";
import { RecomputeError, RecomputeResult } from "./recompute-result.tsx";
import { RecomputeSteps } from "./recompute-steps.tsx";
import { StopButton } from "./stop-button.tsx";
import { useInSight } from "./use-in-sight.ts";
import { useRecompute } from "./use-recompute.ts";

const describeEpoch: Job["describe"] = async (epoch, signal) => {
  const { askApi } = await import("@/lib/recompute/ask-api.ts");
  return askApi(epoch, signal);
};

/** Recomputes any epoch, or a ledger that somebody has as a file. The link can name an epoch. */
export function Verifier() {
  const { state, start, stop } = useRecompute();
  const { steps, result, follow } = useInSight(state);
  const asked = useSearchParams().get("epoch");
  const [text, setText] = useState(asked ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const verify = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const { epoch, problem: found } = readTarget(text);
    // The first lines of a ledger name its epoch, so a file needs nothing else.
    const isFileAlone = text.trim() === "" && file !== null;
    if (epoch === null && !isFileAlone) {
      setProblem(found);
      requestAnimationFrame(() => {
        focusFirstError(form);
      });
      return;
    }
    setProblem(null);
    // From now on a reload or a shared link brings this epoch back. It asks the server for nothing.
    if (epoch !== null) window.history.replaceState(null, "", verifyPage(epoch.distributor, epoch.id));
    follow();
    void start({ epoch, file, describe: describeEpoch });
  };

  const isRunning = state.phase === "running";
  const isFile = state.phase !== "idle" && state.isFile;
  return (
    <div className="grid grid-cols-1 items-start gap-12 lg:grid-cols-2">
      <form className="grid grid-cols-1 gap-6" method="get" noValidate onSubmit={verify}>
        <Field
          error={problem}
          help={<>The link of an epoch, or an address and the number of the epoch: <span className="font-mono text-13 whitespace-nowrap">0x52Fa…91C4 6</span></>}
          label="Epoch"
        >
          {(control) => (
            <Input
              {...control}
              isMono
              name="epoch"
              onChange={(event) => {
                setText(event.target.value);
                setProblem(null);
              }}
              spellCheck={false}
              value={text}
            />
          )}
        </Field>
        <Field help="Only if you have the ledger yourself. The file stays in this browser, nothing is uploaded." label="Ledger file (optional)">
          {(control) => (
            <FileInput
              {...control}
              onChange={(event) => {
                setFile(event.target.files?.[0] ?? null);
                setProblem(null);
              }}
              ref={picker}
            />
          )}
        </Field>
        {/* The text of a quiet button stands at the edge of the page when it needs a line of its own. */}
        <div className="-ml-4 flex flex-wrap gap-3">
          <Button className="ml-4" isLoading={isRunning} type="submit">
            Recompute
          </Button>
          {isRunning && <StopButton onStop={stop} />}
          {file !== null && !isRunning && (
            <Button
              onClick={() => {
                if (picker.current !== null) {
                  picker.current.value = "";
                  picker.current.focus();
                }
                setFile(null);
              }}
              variant="quiet"
            >
              Remove the file ({bytesText(file.size)})
            </Button>
          )}
        </div>
        <NoScript />
      </form>
      <div className="grid grid-cols-1 gap-6">
        <Explanation source="The ledger comes from your file, or from Azara if you have none" />
        <RecomputeSteps expected={{ bytes: null, payouts: null }} ref={steps} state={state} />
        {state.phase === "done" && (
          <>
            <Subject outcome={state.outcome} />
            <RecomputeResult isFile={isFile} outcome={state.outcome} ref={result} />
          </>
        )}
        {state.phase === "failed" && <RecomputeError explanation={{ text: state.explanation.text }} ref={result} />}
      </div>
    </div>
  );
}

/** Which epoch it was about, and what the contract says about it. A file can name another one than expected. */
function Subject({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === "not-a-ledger") return null;
  const { distributor, id } = outcome.epoch;
  const name = (
    <>
      Epoch {id} of <span className="font-mono text-15 whitespace-nowrap">{shortAddress(distributor)}</span>
    </>
  );
  const status = outcome.kind === "computed" ? outcome.status : null;
  if (status === null) return <p>{name}</p>;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Link className="text-link -my-3 inline-block py-3" href={epochPage(distributor, id)}>
        {name}
      </Link>
      <EpochStatus status={status} />
    </div>
  );
}
