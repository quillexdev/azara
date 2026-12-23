"use client";

import type { Address } from "@azara/protocol";
import type { DistributorsResponse } from "@azara/protocol/api";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { SyntheticEvent } from "react";
import { DistributorLink } from "@/components/domain/distributor-link.tsx";
import { recipientsText } from "@/components/domain/policy-text.ts";
import { EpochStatus } from "@/components/domain/statuses.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import { EmptyState } from "@/components/ui/empty-state.tsx";
import { ErrorState } from "@/components/ui/error-state.tsx";
import { Field, focusFirstError, Input } from "@/components/ui/field.tsx";
import { Moment } from "@/components/ui/moment.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { readAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { explainError } from "@/lib/errors.ts";
import { managePage, PAGES } from "@/lib/pages.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";

const POLL_MS = 15_000;
const PAGE_SIZE = 20;

/** The distributors of the connected wallet, and a way to any other. */
export function ManageList() {
  const { address: wallet, isRestoring } = useWallet();
  return (
    <>
      {wallet !== null ? (
        <Owned key={wallet} owner={wallet} />
      ) : isRestoring ? (
        <SkeletonLines count={6} label="Looking for your wallet" />
      ) : (
        <EmptyState
          action={<Button onClick={openWalletDialog}>Connect wallet</Button>}
          text="Stop an epoch, schedule new rules, name a distributor or hand it over."
          title="Connect a wallet to see its distributors."
        />
      )}
      <OpenByAddress />
    </>
  );
}

function Owned({ owner }: { owner: Address }) {
  const { data, error, isPending, hasNextPage, isFetchingNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: ["owned", owner],
    queryFn: ({ pageParam, signal }) => api.distributors({ owner, limit: PAGE_SIZE, cursor: pageParam }, { signal, cache: "no-store" }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    refetchInterval: POLL_MS,
  });
  if (isPending) return <SkeletonLines count={6} label="Loading your distributors" />;
  if (data === undefined) return <ErrorState explanation={explainError(error)} onRetry={() => void refetch()} />;
  const owned = data.pages.flatMap(({ items }) => items);
  if (owned.length === 0) {
    return (
      <EmptyState
        action={<ButtonLink href={PAGES.create}>Create a distributor</ButtonLink>}
        text="A new one appears here a few seconds after it was created."
        title="This wallet doesn't own a distributor."
      />
    );
  }
  return (
    <div className="grid grid-cols-1 justify-items-start gap-4">
      <OwnedTable owned={owned} />
      {hasNextPage && <Button isLoading={isFetchingNextPage} onClick={() => void fetchNextPage()} variant="secondary">Show more</Button>}
    </div>
  );
}

function OwnedTable({ owned }: { owned: DistributorsResponse["items"] }) {
  return (
    <DataTable
      caption="Your distributors"
      columns={[
        {
          header: "Distributor",
          isTitle: true,
          cell: ({ address, name }) => <DistributorLink address={address} href={managePage(address)} name={name} />,
        },
        { header: "Pays out", cell: ({ asset }) => asset.symbol },
        { header: "Recipients", cell: ({ recipients }) => recipientsText(recipients) },
        {
          header: "Latest epoch",
          cell: ({ lastEpoch }) => (lastEpoch === null ? "None yet" : <EpochStatus status={lastEpoch.status} />),
        },
        {
          header: "Period ends",
          isNumber: true,
          cell: ({ nextPeriodEnd }) => (nextPeriodEnd === null ? "Not known" : <span className="max-lg:whitespace-normal"><Moment at={nextPeriodEnd} /></span>),
        },
      ]}
      isWide
      rowKey={({ address }) => address}
      rows={owned}
    />
  );
}

/** The list only has what the wallet owns already, so a distributor on offer needs another way in. */
function OpenByAddress() {
  const router = useRouter();
  const [isMoving, move] = useTransition();
  const [text, setText] = useState("");
  const [isChecked, setIsChecked] = useState(false);
  const { address, problem } = readAddress(text);
  const open = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setIsChecked(true);
    if (address !== null) move(() => { router.push(managePage(address)); });
    else requestAnimationFrame(() => { focusFirstError(form); });
  };
  return (
    <section className="grid grid-cols-1 gap-x-12 gap-y-4 lg:grid-cols-[1fr_2fr]">
      <h2 className="text-21">Open by address</h2>
      <form className="grid max-w-reading grid-cols-1 justify-items-start gap-4" noValidate onSubmit={open}>
        <Field
          className="w-full"
          error={isChecked ? problem : null}
          help="For a distributor that somebody has offered to you, or one with new operators that are due."
          label="Distributor address"
        >
          {(control) => (
            <Input {...control} isMono onChange={(event) => { setText(event.target.value); setIsChecked(false); }} placeholder="0x" spellCheck={false} value={text} />
          )}
        </Field>
        <Button isLoading={isMoving} type="submit" variant="secondary">Open distributor</Button>
      </form>
    </section>
  );
}
