"use client";

import type { Address } from "@azara/protocol";
import type { Asset, ConfigResponse } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode, RefObject } from "react";
import { TextWithAddresses } from "@/components/domain/addresses.tsx";
import { TransactionLink } from "@/components/domain/transaction-status.tsx";
import { PeriodEndLine } from "@/components/manage/period-end-line.tsx";
import { ProfileForm } from "@/components/manage/profile-form.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { QrCode } from "@/components/ui/qr-code.tsx";
import { Skeleton, SkeletonLines } from "@/components/ui/skeleton.tsx";
import { shortAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { bpsText } from "@/lib/format.ts";
import { NETWORK } from "@/lib/network.ts";
import { distributorPage, managePage } from "@/lib/pages.ts";
import { changeDraft, NO_DRAFT } from "@/lib/policy-form/draft.ts";
import type { Sent } from "@/lib/policy-form/draft.ts";
import { useSite } from "@/lib/use-site.ts";
import { useWallet } from "@/lib/wallet.ts";
import { FirstFunds } from "./first-funds.tsx";
import { fundingCode } from "./funding-code.ts";

/** The API reads a new contract some seconds after its block. */
const LOOK_EVERY_MS = 2_000;

type Props = { config: ConfigResponse; sent: Sent; heading: RefObject<HTMLHeadingElement | null> };

/** The distributor exists. What it needs now is an address for its funds, and a name. */
export function Created({ config, sent, heading }: Props) {
  const { address: wallet } = useWallet();
  const { data: distributor, refetch } = useQuery({
    queryKey: ["distributor", sent.distributor],
    queryFn: ({ signal }) => api.distributor(sent.distributor, { signal, cache: "no-store" }),
    refetchInterval: ({ state }) => (state.data === undefined ? LOOK_EVERY_MS : false),
  });
  const splitter = useSplitter(sent, distributor?.splitters.map(({ address }) => address) ?? []);
  const asset = config.assets.find(({ address }) => address === sent.asset) ?? distributor?.asset;
  const target = sent.splitter === null ? sent.distributor : splitter;
  const owner = distributor?.owner ?? sent.owner;

  return (
    <>
      <div className="grid gap-3">
        <h1 className="text-38 focus-visible:outline-none" ref={heading} tabIndex={-1}>Your distributor is ready</h1>
        <p className="max-w-measure text-muted">
          It belongs to {owner === wallet ? "your wallet" : <TextWithAddresses text={shortAddress(owner)} />}. The rules you chose are public. <TransactionLink hash={sent.hash} />
        </p>
      </div>
      <Section title={sent.splitter === null ? "Send funds to this address" : "Send revenue to the splitter"}>
        {asset === undefined ? <SkeletonLines count={5} /> : (
          <>
            {sent.splitter !== null && (
              <p className="max-w-measure">
                The splitter passes {bpsText(sent.splitter.shareBps)} of the {asset.symbol} it receives on to the distributor. The rest, and all
                other tokens, belong to <TextWithAddresses text={shortAddress(sent.splitter.beneficiary)} />. The rest waits in the splitter until
                someone sends it there. Anyone can do that on the public page.
              </p>
            )}
            <Funding asset={asset} isShared={sent.splitter !== null} target={target} />
          </>
        )}
      </Section>
      <Section title="Give it a name">
        {distributor === undefined ? (
          <>
            <p className="text-muted">Azara is reading the new contract. This takes a few seconds.</p>
            <SkeletonLines count={4} label="Waiting for the new contract" />
          </>
        ) : owner === wallet ? (
          <ProfileForm distributor={distributor} onSettled={() => void refetch()} />
        ) : (
          <p className="max-w-measure">Only its issuer can do that. Connect <TextWithAddresses text={shortAddress(owner)} /> and open Manage.</p>
        )}
      </Section>
      <Section title="What comes next">
        <p className="max-w-measure">Share the public page. It shows every epoch, and anyone can recompute it.</p>
        <p className="max-w-measure">
          After each period, look at its epoch during the review period. {owner === wallet ? "You are" : "The issuer is"} the last one who can stop
          it, and Azara sends no messages.
        </p>
        {distributor !== undefined && <PeriodEndLine distributor={distributor} />}
        <div className="flex flex-wrap items-start gap-3">
          {/* Both pages need what the API knows. */}
          {distributor !== undefined && (
            <>
              <ButtonLink href={distributorPage(sent.distributor)} variant="secondary">Open the public page</ButtonLink>
              <ButtonLink href={managePage(sent.distributor)} variant="secondary">Manage this distributor</ButtonLink>
            </>
          )}
          <Button onClick={() => { changeDraft(() => NO_DRAFT); }} variant="quiet">Create another distributor</Button>
        </div>
      </Section>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-line pt-6">
      <h2 className="text-21">{title}</h2>
      {children}
    </section>
  );
}

/** The address of the splitter: from the receipt, or else the one of the API's that has exactly the chosen settings on chain. */
function useSplitter({ distributor, splitter }: Sent, candidates: readonly Address[]): Address | null {
  const { data } = useQuery({
    queryKey: ["splitter", distributor, candidates],
    queryFn: async () => {
      if (splitter === null) return null;
      const [{ publicClient }, { isSplitterOf }] = await Promise.all([import("@/lib/chain.ts"), import("@/lib/policy-form/creation.ts")]);
      for (const candidate of candidates) {
        if (await isSplitterOf(publicClient, settings.factory, candidate, { ...splitter, distributor })) return candidate;
      }
      return null;
    },
    enabled: splitter?.address === null && candidates.length > 0,
  });
  return splitter?.address ?? data ?? null;
}

/** Funds go to this address for good, so it isn't handed out while the site and its server disagree. */
function Funding({ asset, target, isShared }: { asset: Asset; target: Address | null; isShared: boolean }) {
  const { transactionsOff } = useSite();
  if (transactionsOff !== null) return <p className="max-w-measure font-medium">{transactionsOff}</p>;
  return (
    <div className="grid items-start gap-x-12 gap-y-6 sm:grid-cols-[12rem_minmax(0,1fr)]">
      {target === null ? (
        <Skeleton className="size-48" />
      ) : (
        <QrCode className="size-48" label="Funding address as a QR code" text={fundingCode(asset.address, target, settings.chainId)} />
      )}
      <div className="grid gap-6">
        <div className="grid gap-2">
          {target === null ? <Skeleton className="h-6 w-full" /> : <AddressChip address={target} isFull label="Funding address" />}
          <p className="max-w-measure">
            Send only {asset.symbol} on {NETWORK}.{" "}
            {isShared
              ? "What reaches the distributor can't be taken back. It leaves only through claims."
              : "Funds can't be taken back. They leave the distributor only through claims."}
          </p>
        </div>
        {target !== null && <FirstFunds asset={asset} target={target} />}
      </div>
    </div>
  );
}
