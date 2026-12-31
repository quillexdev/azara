"use client";

import type { Address } from "@azara/protocol";
import type { Asset, DistributorResponse } from "@azara/protocol/api";
import { useEffect, useRef, useState } from "react";
import { TransactionStatus } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { Amount } from "@/components/ui/amount.tsx";
import { Button } from "@/components/ui/button.tsx";
import { DataTable } from "@/components/ui/data-table.tsx";
import type { Column } from "@/components/ui/data-table.tsx";
import { shortAddress } from "@/lib/address.ts";
import { cx } from "@/lib/classes.ts";
import { bpsText } from "@/lib/format.ts";
import { useSite } from "@/lib/use-site.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";

type Splitter = DistributorResponse["splitters"][number];

type Props = {
  /** Which of them these are. Only assistive technology reads it. */
  caption: string;
  distributor: Address;
  asset: Asset;
  splitters: readonly Splitter[];
};

/** Two of these tables can stand one below the other. Their columns only line up when the contents don't decide the widths. */
const WIDTHS = "[&_th:nth-child(1)]:w-1/4 [&_th:nth-child(2)]:w-[9%] [&_th:nth-child(3)]:w-[23%] [&_th:nth-child(4)]:w-1/4";

/** Splitters that lead to a distributor. Anybody can release what has arrived in them. */
export function Splitters({ caption, distributor, asset, splitters }: Props) {
  const { transactionsOff } = useSite();
  const { address: wallet } = useWallet();
  const { state, isBusy, send } = useTransaction();
  const [released, setReleased] = useState<Address | null>(null);
  const { newest, follow } = useReleased(distributor, splitters);

  const release = async (splitter: Splitter) => {
    if (wallet === null) {
      openWalletDialog();
      return;
    }
    setReleased(splitter.address);
    const { splitterAbi } = await import("@azara/protocol/abi");
    const receipt = await send(
      { to: splitter.address, abi: splitterAbi, functionName: "release", args: [] },
      // The asset can refuse the transfer, for example because it has frozen the address of the distributor.
      { done: "Released the funds", texts: { TransferFailed: `This distributor can't receive ${asset.symbol} right now. Its share waits in the splitter.` } },
    );
    if (receipt !== null) await follow(splitter);
  };

  const action: Column<Splitter> = {
    header: "Release",
    isNumber: true,
    cell: (splitter) => (
      <Button isLoading={isBusy && released === splitter.address} onClick={() => void release(splitter)} variant="secondary">
        Release
        <span className="sr-only"> the funds of splitter {shortAddress(splitter.address)}</span>
      </Button>
    ),
  };

  return (
    <div className={cx("grid grid-cols-1 gap-4", WIDTHS)}>
      <DataTable
        caption={caption}
        columns={[
          { header: "Splitter", isTitle: true, cell: ({ address }) => <AddressChip address={address} label="Splitter" /> },
          { header: "Share", isNumber: true, cell: ({ shareBps }) => bpsText(shareBps) },
          {
            header: "Received",
            isNumber: true,
            cell: ({ totalReceived, totalShared }) => (
              <>
                <Amount asset={asset} isCompact value={totalReceived} />
                <span className="block text-13 text-muted">
                  <Amount asset={asset} isCompact value={totalShared} /> sent here
                </span>
              </>
            ),
          },
          { header: "Rest goes to", cell: ({ beneficiary }) => <AddressChip address={beneficiary} label="Beneficiary" /> },
          ...(transactionsOff === null ? [action] : []),
        ]}
        isWide
        rowKey={({ address }) => address}
        rows={newest}
      />
      <TransactionStatus state={state} />
    </div>
  );
}

/** Both totals only grow, and every release adds to at least one of them. So the larger sum is the newer one. */
const sumOf = ({ totalReceived, totalShared }: Splitter) => BigInt(totalReceived) + BigInt(totalShared);

const POLL_MS = 2_000;
/** After that the page shows it on its own, because it refreshes anyway. */
const MOST_POLLS = 30;

/** The totals of the page, or newer ones that the API gave after a release of this visit. */
function useReleased(distributor: Address, splitters: readonly Splitter[]) {
  const [later, setLater] = useState<readonly Splitter[]>([]);
  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const newerOf = (shown: Splitter): Splitter => {
    const found = later.find(({ address }) => address === shown.address);
    return found !== undefined && sumOf(found) > sumOf(shown) ? found : shown;
  };

  const follow = async (released: Splitter) => {
    const { api } = await import("@/lib/api.ts");
    for (let polls = 0; polls < MOST_POLLS && isOpen.current; polls += 1) {
      const answer = await api.distributor(distributor, { cache: "no-store" }).catch(() => null);
      const found = answer?.splitters.find(({ address }) => address === released.address);
      if (answer !== null && found !== undefined && sumOf(found) > sumOf(released)) {
        setLater(answer.splitters);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  };

  return { newest: splitters.map(newerOf), follow };
}
