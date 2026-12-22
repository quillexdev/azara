"use client";

import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";
import { useState } from "react";
import { PolicyDiff } from "@/components/domain/policy-diff.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { useTokenCheck } from "@/components/policy/use-token-check.ts";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { dateText } from "@/lib/format.ts";
import { entriesOf, NO_POLICY } from "@/lib/policy-form/policy.ts";
import { Action, loadCalls } from "./action.tsx";
import type { OnChain } from "./on-chain.ts";
import { RulesForm } from "./rules-form.tsx";
import { Section } from "./section.tsx";

type Props = { distributor: DistributorResponse; onChain: OnChain; config: ConfigResponse; onChanged: () => void };

/** The rules that count, the ones that are scheduled, and the way to new ones. */
export function RulesSection({ distributor, onChain, config, onChanged }: Props) {
  const [isEditing, setIsEditing] = useState(false);
  const { address, asset, policy, recipients } = distributor;
  const supported = config.assets.find((item) => item.address === asset.address);
  return (
    <Section title="Rules">
      <PolicySentence asset={asset} policy={policy} recipients={recipients} />
      {onChain.pendingPolicy !== null && (
        <>
          <Scheduled change={onChain.pendingPolicy} distributor={distributor} />
          <Action onDone={onChanged} run={async (send) => send((await loadCalls()).cancelPolicy(address), { done: "New rules taken back" })}>
            Take the new rules back
          </Action>
        </>
      )}
      {supported === undefined ? (
        <p className="max-w-measure text-muted wrap-anywhere">Azara doesn&apos;t serve distributors that pay out {asset.symbol}, so it can&apos;t check new rules for this one.</p>
      ) : isEditing ? (
        <Editor
          asset={supported}
          config={config}
          distributor={distributor}
          hasScheduled={onChain.pendingPolicy !== null}
          onClose={() => { setIsEditing(false); }}
          onScheduled={() => { setIsEditing(false); onChanged(); }}
        />
      ) : (
        <Button onClick={() => { setIsEditing(true); }} variant="secondary">Schedule new rules</Button>
      )}
    </Section>
  );
}

/** The chain only knows the hash. The API has the rules behind it, some seconds after they were scheduled. */
function Scheduled({ change, distributor }: { change: NonNullable<OnChain["pendingPolicy"]>; distributor: DistributorResponse }) {
  const { policy, recipients, pendingPolicy, asset } = distributor;
  const next = pendingPolicy?.policyHash === change.policyHash ? pendingPolicy : null;
  return (
    <div className="grid w-full grid-cols-1 gap-4 border-l-4 border-warn pl-4 sm:pl-6">
      <h3 className="text-17">New rules are scheduled</h3>
      <p className="max-w-measure">Takes effect for the first period that starts after {dateText(change.effectiveAt)}.</p>
      {next === null ? (
        <SkeletonLines count={4} label="Reading the new rules" />
      ) : next.policy === null ? (
        <p className="max-w-measure">
          Nobody has published them yet. Only their hash is known: <span className="font-mono text-15 break-all">{change.policyHash}</span>
        </p>
      ) : policy === null ? (
        <PolicySentence asset={asset} policy={next.policy} recipients={next.recipients} />
      ) : (
        <PolicyDiff after={{ policy: next.policy, recipients: next.recipients }} asset={asset} before={{ policy, recipients }} />
      )}
    </div>
  );
}

type EditorProps = {
  distributor: DistributorResponse;
  asset: ConfigResponse["assets"][number];
  config: ConfigResponse;
  hasScheduled: boolean;
  onScheduled: () => void;
  onClose: () => void;
};

/** Starts from the rules that count now. Where they exclude contracts, the list of contracts has to be there first. */
function Editor({ distributor, ...rest }: EditorProps) {
  const { policy } = distributor;
  const { check, isChecking } = useTokenCheck(policy?.mode === "holders-twab" ? policy.token : "");
  if (isChecking) return <SkeletonLines count={6} label="Checking the token" />;
  return <RulesForm {...rest} distributor={distributor} first={policy === null ? NO_POLICY : entriesOf(policy, rest.asset, check)} />;
}
