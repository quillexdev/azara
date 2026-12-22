// Only for checks on the workbench, see page.tsx: the components that need a state of their own.
"use client";

import type { Hex } from "@azara/protocol";
import { distributorAbi } from "@azara/protocol/abi";
import type { AccountPayoutsResponse } from "@azara/protocol/api";
import { useState } from "react";
import { BranchView } from "@/components/branch/branch-view.tsx";
import { recomputeOf } from "@/components/branch/branch.ts";
import type { Branch, Recompute } from "@/components/branch/branch.ts";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { Checkbox, Field, Input, RadioGroup, Select, Textarea } from "@/components/ui/field.tsx";
import { StepWizard } from "@/components/ui/step-wizard.tsx";
import { api } from "@/lib/api.ts";
import { recompute } from "@/lib/recompute.ts";
import { showToast } from "@/lib/toasts.ts";
import { useSite } from "@/lib/use-site.ts";
import { useTransaction } from "@/lib/use-transaction.ts";

type Who = "holders" | "fixed";

export function FormDemo() {
  const [who, setWho] = useState<Who | null>("holders");
  return (
    <form className="grid max-w-measure gap-8">
      <Field help="Nothing is paid out while the pool is smaller than this." label="Minimum pool">
        {(control) => <Input {...control} defaultValue="0.5" inputMode="decimal" suffix="ETH" />}
      </Field>
      <Field error="This address isn't an ERC-20 token." help="The token whose holders get paid." label="Token address">
        {(control) => <Input {...control} defaultValue="0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4" isMono />}
      </Field>
      <Field label="Period">
        {(control) => (
          <Select {...control}>
            <option>Every week</option>
            <option>Every day</option>
          </Select>
        )}
      </Field>
      <Field error="Line 2: the share must be a whole number." label="Recipients">
        {(control) => <Textarea {...control} defaultValue={"0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4, 50\n0x1111111111111111111111111111111111111111, x"} isMono />}
      </Field>
      <RadioGroup<Who>
        choices={[
          { value: "holders", label: "Token holders", description: "Everybody who holds a token, by average balance." },
          { value: "fixed", label: "Fixed list", description: "Addresses and shares that you choose." },
        ]}
        legend="Who gets paid?"
        name="who"
        onChange={setWho}
        value={who}
      />
      <Checkbox error="Confirm this to go on.">I understand that the payout asset can&apos;t be withdrawn once it&apos;s in the distributor.</Checkbox>
    </form>
  );
}

const STEPS = ["Payout asset", "Recipients", "Schedule", "Fixed share", "Review"];

export function WizardDemo() {
  const [current, setCurrent] = useState(2);
  return (
    <StepWizard
      current={current}
      onGoTo={setCurrent}
      steps={STEPS}
      summary={
        <dl className="grid gap-3 text-15 [&_dt]:text-muted">
          <div>
            <dt>Payout asset</dt>
            <dd>ETH</dd>
          </div>
          <div>
            <dt>Recipients</dt>
            <dd>Holders of ROSE</dd>
          </div>
        </dl>
      }
    >
      <Field label="Review period">{(control) => <Input {...control} defaultValue="1 day" />}</Field>
      <div className="mt-8 flex gap-3">
        <Button onClick={() => { setCurrent((step) => Math.min(step + 1, STEPS.length - 1)); }}>Continue</Button>
        <Button onClick={() => { setCurrent((step) => Math.max(step - 1, 0)); }} variant="secondary">Back</Button>
      </div>
    </StepWizard>
  );
}

export function OverlayDemo() {
  const [isOpen, setIsOpen] = useState(false);
  const close = () => { setIsOpen(false); };
  return (
    <div className="flex flex-wrap gap-4">
      <Button onClick={() => { setIsOpen(true); }} variant="secondary">Open the dialog</Button>
      <Button
        onClick={() => {
          showToast({ tone: "done", text: "Claimed 3 payouts", link: { href: "https://example.com", text: "View transaction" } });
          showToast({ tone: "failed", text: "This epoch isn't open for claims." });
        }}
        variant="secondary"
      >
        Show two toasts
      </Button>
      <Dialog
        actions={
          <>
            <Button onClick={close} variant="danger">Stop this epoch</Button>
            <Button onClick={close} variant="secondary">Keep it</Button>
          </>
        }
        isOpen={isOpen}
        onClose={close}
        title="Stop this epoch"
      >
        <p>This cancels epoch 7. Its 6.4 ETH returns to the pool. You can propose it again later.</p>
      </Dialog>
    </div>
  );
}

type Payout = AccountPayoutsResponse["items"][number];

/** The way of a transaction from the click to the receipt. */
export function ClaimDemo({ account, payout, label }: { account: `0x${string}`; payout: Payout; label: string }) {
  const { transactionsOff } = useSite();
  const { state, isBusy, send } = useTransaction();
  const claim = () =>
    send(
      {
        to: payout.distributor, abi: distributorAbi, functionName: "claim",
        args: [BigInt(payout.epochId), account, BigInt(payout.amount), payout.proof ?? []],
      },
      { done: "Claimed 1 payout" },
    );
  return (
    <div className="grid justify-items-start gap-4">
      <Button disabledReason={transactionsOff} isLoading={isBusy} onClick={() => void claim()}>{label}</Button>
      <TransactionStatus state={state} />
    </div>
  );
}

/** Plays the steps that a computation in the browser reports. */
/** The real thing: the ledger of the epoch, computed again in a worker. */
export function RecomputeDemo({ branch, dataHash }: { branch: Branch; dataHash: Hex }) {
  const [shown, setShown] = useState<Recompute | null>(null);
  const run = async (root: Hex) => {
    setShown(null);
    const result = await recompute(await api.ledger(dataHash), {
      onProgress: (progress) => {
        setShown(recomputeOf(progress));
      },
    });
    setShown({ leaves: 1, tree: 1, isMatch: result.root === root });
  };
  return (
    <div className="grid gap-4">
      <BranchView branch={branch} recompute={shown} />
      <div className="flex gap-3">
        <Button onClick={() => void run(branch.root)} variant="secondary">Recompute</Button>
        <Button onClick={() => void run(dataHash)} variant="secondary">Recompute with a wrong root</Button>
      </div>
    </div>
  );
}
