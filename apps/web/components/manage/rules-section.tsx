"use client";

import type { Hex } from "@azara/protocol";
import type { ConfigResponse, DistributorResponse } from "@azara/protocol/api";
import { useState } from "react";
import { PolicyDiff } from "@/components/domain/policy-diff.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { useTokenCheck } from "@/components/policy/use-token-check.ts";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { dateText } from "@/lib/format.ts";
import { entriesOf, NO_POLICY } from "@/lib/policy-form/policy.ts";
import { useNow } from "@/lib/use-now.ts";
import { Action, loadCalls } from "./action.tsx";
import { rulesSince, stoppable } from "./catch-up.ts";
import { blockedText, RULES_REVERTS } from "./new-rules.ts";
import type { OnChain } from "./on-chain.ts";
import { PublishRules } from "./publish-rules.tsx";
import { RulesForm } from "./rules-form.tsx";
import type { Rules } from "./rules-form.tsx";
import { Pending, Section } from "./section.tsx";

type Props = { distributor: DistributorResponse; onChain: OnChain; config: ConfigResponse; onChanged: () => void };

/** The rules that count, the ones that are scheduled, and the way to new ones. */
export function RulesSection({ distributor, onChain, config, onChanged }: Props) {
  const now = useNow();
  const [isEditing, setIsEditing] = useState(false);
  const { address, asset } = distributor;
  const supported = config.assets.find((item) => item.address === asset.address);
  const change = onChain.pendingPolicy;
  const since = now === null ? null : rulesSince(onChain, now);
  // The contract names the old rules until the first epoch by the new ones.
  const named = rulesOf(distributor, onChain.policyHash) ?? distributor;
  const next = change === null ? null : rulesOf(distributor, change.policyHash);
  const current = since === null || next === null ? named : next;
  const epoch = since === null ? null : stoppable(onChain);
  const blocked = epoch === null ? null : blockedText(epoch);
  return (
    <Section title="Rules">
      <PolicySentence asset={asset} policy={current.policy} recipients={current.recipients} />
      {current.policy === null && <PublishRules hash={current.policyHash} key={current.policyHash} onPublished={onChanged} />}
      {change !== null && now !== null && (
        <Pending>
          <h3 className="text-17">{since === null ? "New rules are scheduled" : "New rules have taken effect"}</h3>
          <p className="max-w-measure">{since === null ? startText(change.effectiveAt, now) : sinceText(since, epoch !== null)}</p>
          <Comparison asset={asset} hash={change.policyHash} isDone={since !== null} named={named} next={next} onPublished={onChanged} />
          {since === null && (
            <Action
              onDone={onChanged}
              run={async (send) => send((await loadCalls()).cancelPolicy(address), { done: "New rules taken back", texts: RULES_REVERTS })}
            >
              Take the new rules back
            </Action>
          )}
        </Pending>
      )}
      {supported === undefined ? (
        <p className="max-w-measure text-muted wrap-anywhere">Azara doesn&apos;t serve distributors that pay out {asset.symbol}, so it can&apos;t check new rules for this one.</p>
      ) : isEditing ? (
        <Editor
          asset={supported}
          blocked={blocked}
          config={config}
          distributor={distributor}
          hasScheduled={change !== null && since === null}
          onClose={() => { setIsEditing(false); }}
          onScheduled={() => { setIsEditing(false); onChanged(); }}
          rules={current}
        />
      ) : (
        <Button disabledReason={blocked} onClick={() => { setIsEditing(true); }} variant="secondary">Schedule new rules</Button>
      )}
    </Section>
  );
}

/** The chain only knows hashes. The API has the rules behind them, some seconds after they were scheduled. */
function rulesOf(distributor: DistributorResponse, hash: Hex): Rules | null {
  return [distributor, distributor.pendingPolicy].find((rules) => rules?.policyHash === hash) ?? null;
}

/** The delay can be over long before the rules count, for example when there was nothing to pay out. */
function startText(effectiveAt: number, now: number): string {
  const start = `Takes effect for the first period that starts after ${dateText(effectiveAt)}.`;
  return now < effectiveAt ? start : `${start} They start right after an epoch that covers everything before them.`;
}

function sinceText(since: number, canMove: boolean): string {
  const start = `They count for the period that began on ${dateText(since)}`;
  return canMove ? `${start}.` : `${start}, so you can't take them back anymore.`;
}

type ComparisonProps = {
  asset: DistributorResponse["asset"];
  named: Rules;
  hash: Hex;
  /** The rules with this hash. Null while the API doesn't know them yet. */
  next: Rules | null;
  /** They count already, so the page shows them as the current ones. */
  isDone: boolean;
  onPublished: () => void;
};

/** The scheduled rules next to those that the contract names. */
function Comparison({ asset, named: { policy, recipients }, hash, next, isDone, onPublished }: ComparisonProps) {
  if (next === null) return <SkeletonLines count={4} label="Reading the new rules" />;
  if (next.policy === null) {
    // Rules that count already have their form at the top of the section.
    if (isDone) return null;
    return (
      <>
        <p className="max-w-measure">
          Nobody has published them yet. Only their hash is known: <span className="font-mono text-15 break-all">{hash}</span>
        </p>
        <PublishRules hash={hash} key={hash} onPublished={onPublished} />
      </>
    );
  }
  if (policy === null) return isDone ? null : <PolicySentence asset={asset} policy={next.policy} recipients={next.recipients} />;
  return <PolicyDiff after={{ policy: next.policy, recipients: next.recipients }} asset={asset} before={{ policy, recipients }} isDone={isDone} />;
}

type EditorProps = {
  distributor: DistributorResponse;
  rules: Rules;
  asset: ConfigResponse["assets"][number];
  config: ConfigResponse;
  blocked: string | null;
  hasScheduled: boolean;
  onScheduled: () => void;
  onClose: () => void;
};

/** Starts from the rules that count when it opens. Where they exclude contracts, the list of contracts has to be there first. */
function Editor(props: EditorProps) {
  const { asset } = props;
  // Others may begin to count while somebody types, and that must not empty the fields.
  const [{ policy }] = useState(props.rules);
  const { check, isChecking } = useTokenCheck(policy?.mode === "holders-twab" ? policy.token : "");
  if (isChecking) return <SkeletonLines count={6} label="Checking the token" />;
  return <RulesForm {...props} first={policy === null ? NO_POLICY : entriesOf(policy, asset, check)} />;
}
