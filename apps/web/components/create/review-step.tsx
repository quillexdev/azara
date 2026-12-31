"use client";

import type { Address } from "@azara/protocol";
import type { ConfigResponse } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ReactNode } from "react";
import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { PolicySentence } from "@/components/domain/policy-sentence.tsx";
import { SendButton } from "@/components/domain/send-button.tsx";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonRow } from "@/components/ui/button-row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Checkbox, Field, Input } from "@/components/ui/field.tsx";
import { AlertIcon, Spinner } from "@/components/ui/icons.tsx";
import { Link } from "@/components/ui/link.tsx";
import { readAddress, readRecipient, withChecksum } from "@/lib/address.ts";
import { CONTRACTS_NOT_LIVE } from "@/lib/errors.ts";
import { durationText } from "@/lib/format.ts";
import { to } from "@/lib/pages.ts";
import { STEPS } from "@/lib/policy-form/create.ts";
import type { CreateContext, CreateField } from "@/lib/policy-form/create.ts";
import type { Fact } from "@/lib/policy-form/describe.ts";
import { readPolicy, recipientsOf } from "@/lib/policy-form/policy.ts";
import type { Problems } from "@/lib/policy-form/policy.ts";
import type { useCreation } from "./use-creation.ts";
import type { StepProps } from "./wizard.tsx";

type Props = StepProps & {
  asset: ConfigResponse["assets"][number];
  context: CreateContext;
  facts: readonly Fact[];
  /** All of them, also those that nobody has asked for yet. */
  openProblems: Problems<CreateField>;
  onGoTo: (step: number) => void;
  creation: ReturnType<typeof useCreation>;
};

/** The positions of the steps that need more than their facts. */
const [RECIPIENTS, FIXED_SHARE] = [1, 3];

/** Everything once more in full, who will own it, and the button that makes it real. */
export function ReviewStep({ entries, onChange, problems, openProblems, asset, context, facts, onGoTo, creation }: Props) {
  const { config, check, wallet } = context;
  const { operators, limits } = config;
  const policy = useMemo(() => readPolicy(entries.policy, { config, asset, check }).value, [entries.policy, config, asset, check]);
  const typedOwner = entries.owner ?? (wallet === null ? "" : withChecksum(wallet));
  const owner = readRecipient(typedOwner).address;
  const { data: isSingleKey } = useQuery({
    queryKey: ["single key", owner],
    queryFn: async () => {
      const [{ publicClient }, creationModule] = await Promise.all([import("@/lib/chain.ts"), import("@/lib/policy-form/creation.ts")]);
      return owner !== null && (await creationModule.isSingleKey(publicClient, owner));
    },
    enabled: owner !== null,
    staleTime: Infinity,
  });
  /** An owner like that has taken the advice already, but may find out too late that it can't connect here. */
  const isContractElsewhere = isSingleKey === false && owner !== wallet;

  const details: Partial<Record<number, ReactNode>> = {
    [RECIPIENTS]: (
      <>
        {policy !== null && (
          <PolicySentence
            asset={asset}
            isFull
            policy={policy}
            recipients={recipientsOf(policy, check)}
          />
        )}
      </>
    ),
    [FIXED_SHARE]: entries.hasSplitter && <FullAddress address={readAddress(entries.beneficiary).address} label="Beneficiary" />,
  };

  return (
    <>
      <div className="grid">
        {STEPS.slice(0, -1).map(({ name, fields }, index) => (
          <section className="grid gap-3 border-t border-line py-6" key={name}>
            <div className="flex items-center justify-between gap-4">
              <h3 className="text-17">{name}</h3>
              <Button className="-my-2 -mr-4" onClick={() => { onGoTo(index); }} variant="quiet">
                Change<span className="sr-only"> {name.toLowerCase()}</span>
              </Button>
            </div>
            {/* The sentence about the recipients says more than their number. */}
            {(index !== RECIPIENTS || policy === null) && <Facts facts={facts.filter(({ step }) => step === index)} title={name} />}
            {details[index]}
            {fields.map((field) => openProblems[field] !== undefined && (
              <p className="flex gap-2 text-15 font-medium text-danger" key={field}>
                <AlertIcon className="mt-0.5 size-4" />
                {openProblems[field]}
              </p>
            ))}
          </section>
        ))}
        <section className="grid gap-3 border-t border-line py-6">
          <Field
            error={problems.owner}
            help="The owner is the issuer of the distributor. Only this address can change it later."
            label="Owner"
          >
            {(control) => (
              <Input
                {...control}
                isMono
                onChange={(event) => { onChange({ owner: event.target.value }); }}
                placeholder="0x"
                readOnly={creation.isCreating}
                spellCheck={false}
                value={typedOwner}
              />
            )}
          </Field>
          <div aria-live="polite" className="flex max-w-measure gap-2 empty:absolute">
            {(isSingleKey === true || isContractElsewhere) && (
              <>
                <AlertIcon className="mt-0.5 text-warn" />
                <div className="grid gap-1">
                  {isSingleKey && <p>Consider a multisig. Whoever holds this key can stop epochs and schedule changes.</p>}
                  <p>
                    This website only connects to wallets in your browser. Check first that {isSingleKey ? "your multisig" : "this owner"} can{" "}
                    <Link className="text-link" href={to("/docs/roles-and-limits#manage-without-this-website")}>
                      call <code className="font-mono text-15">cancel(id)</code> on the distributor without it
                    </Link>
                    .
                  </p>
                </div>
              </>
            )}
          </div>
        </section>
        <section className="grid gap-3 border-t border-line py-6">
          <h3 className="text-17">Operators</h3>
          <p className="max-w-measure">Azara runs both. The publisher computes and proposes every epoch, and the attester computes it again before it counts.</p>
          {operators === null ? (
            <p className="text-muted">Their addresses are known once the contracts are live.</p>
          ) : (
            <dl className="grid gap-x-8 sm:grid-cols-2">
              {[["Publisher", operators.publisher] as const, ["Attester", operators.attester] as const].map(([label, address]) => (
                <div key={label}>
                  <dt className="text-15 text-muted">{label}</dt>
                  <dd><AddressChip address={address} label={label} /></dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <section className="grid gap-3 border-y border-line py-6">
          <h3 className="text-17">What the issuer can do</h3>
          <ul className="grid max-w-measure list-disc gap-1 pl-6 marker:text-muted">
            <li>Stop an epoch until claims open. Its funds return to the pool.</li>
            <li>Schedule new rules or new operators, announced at least {durationText(limits.roleDelay)} before they count.</li>
            <li>Return tokens other than {asset.symbol} that somebody sent by mistake.</li>
            <li>Hand the distributor over to a new owner, who has to accept it.</li>
          </ul>
          <p className="max-w-measure">The issuer can&apos;t withdraw {asset.symbol}, pause claims or change the amounts of an epoch.</p>
          <p className="max-w-measure">
            Nobody can ever change the payout asset, the review period
            {entries.hasSplitter ? ", the claim window or the percentage of the splitter" : " or the claim window"}.
          </p>
        </section>
      </div>
      <div className="grid gap-6">
        <Checkbox checked={entries.knowsNoWayBack} error={problems.knowsNoWayBack} onChange={(event) => { onChange({ knowsNoWayBack: event.target.checked }); }}>
          I understand that the payout asset can&apos;t be withdrawn once it&apos;s in the distributor.
        </Checkbox>
        <Checkbox checked={entries.knowsTheLaw} error={problems.knowsTheLaw} onChange={(event) => { onChange({ knowsTheLaw: event.target.checked }); }}>
          I&apos;m responsible for making sure this payout program is lawful where I operate.
        </Checkbox>
      </div>
      <div className="grid justify-items-start gap-4">
        <ButtonRow>
          <SendButton disabledReason={config.contractsReady ? null : CONTRACTS_NOT_LIVE} isLoading={creation.isCreating} type="submit">
            Create distributor
          </SendButton>
          <Button onClick={() => { onGoTo(FIXED_SHARE); }} variant="quiet">Back</Button>
        </ButtonRow>
        <div aria-live="polite" className="grid gap-3 empty:absolute">
          {creation.isLookingForEarlier && (
            <p className="max-w-measure">Your wallet was already asked to create this distributor. If you confirmed it, the distributor opens here as soon as it exists.</p>
          )}
          {creation.isPublishing && (
            <p className="flex max-w-measure gap-2">
              <Spinner className="mt-0.5" />
              Publishing the rules, so that anyone can check them. This can take up to 45 seconds.
            </p>
          )}
        </div>
        <TransactionStatus state={creation.state} />
      </div>
    </>
  );
}

/** A label that only repeats the title above it is left to those who can't see that. */
function Facts({ title, facts }: { title: string; facts: readonly Fact[] }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
      {facts.map(({ label, text }) => (
        <div key={label}>
          <dt className={label === title ? "sr-only" : "text-15 text-muted"}>{label}</dt>
          <dd className="wrap-anywhere"><TextWithAddresses text={text} /></dd>
        </div>
      ))}
    </dl>
  );
}

/** Money or rights depend on it, so every digit is shown. */
function FullAddress({ address, label }: { address: Address | null; label: string }) {
  if (address === null) return null;
  return (
    <div>
      <p className="text-15 text-muted">{label}</p>
      <AddressChip address={address} isFull label={label} />
    </div>
  );
}
