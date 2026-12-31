"use client";

import type { Address } from "@azara/protocol";
import type { Asset, DistributorResponse } from "@azara/protocol/api";
import { useState } from "react";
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
import type { Held } from "./held.ts";
import { useHeld } from "./use-held.ts";

type Splitter = DistributorResponse["splitters"][number];

type Props = {
  /** Which of them these are. Only assistive technology reads it. */
  caption: string;
  asset: Asset;
  splitters: readonly Splitter[];
};

/** Two of these tables can stand one below the other. Their columns only line up when the contents don't decide the widths. */
const WIDTHS = "[&_th:nth-child(1)]:w-1/4 [&_th:nth-child(2)]:w-[9%] [&_th:nth-child(3)]:w-[23%] [&_th:nth-child(4)]:w-1/4";

/** Splitters that lead to a distributor. Anybody can release what has arrived in them, and send the rest to the beneficiary. */
export function Splitters({ caption, asset, splitters }: Props) {
  const { transactionsOff } = useSite();
  const { address: wallet } = useWallet();
  const { state, isBusy, send } = useTransaction();
  const [pressed, setPressed] = useState("");
  const { place, held, read } = useHeld(splitters, transactionsOff === null);

  const press = async (functionName: "release" | "withdraw", address: Address) => {
    // There is one status for the whole table, so one thing after the other.
    if (isBusy) return;
    if (wallet === null) {
      openWalletDialog();
      return;
    }
    setPressed(`${functionName} ${address}`);
    const { splitterAbi } = await import("@azara/protocol/abi");
    const receipt = await send({ to: address, abi: splitterAbi, functionName, args: [] }, wordsFor(asset.symbol)[functionName]);
    // Also without a receipt, because somebody else may have been faster.
    await read(receipt?.blockNumber);
  };
  const isPressed = (functionName: string, address: Address) => isBusy && pressed === `${functionName} ${address}`;

  const actions: Column<Splitter> = {
    header: "Send on",
    isNumber: true,
    cell: ({ address }) => (
      <div className="flex flex-wrap justify-end gap-2">
        <Button isLoading={isPressed("release", address)} onClick={() => void press("release", address)} variant="secondary">
          Release
          <span className="sr-only"> the funds of splitter {shortAddress(address)}</span>
        </Button>
        <Button isLoading={isPressed("withdraw", address)} onClick={() => void press("withdraw", address)} variant="secondary">
          Send the rest
          <span className="sr-only"> of splitter {shortAddress(address)} to its beneficiary</span>
        </Button>
      </div>
    ),
  };

  return (
    <div className={cx("grid grid-cols-1 gap-4", WIDTHS)} ref={place}>
      <DataTable
        caption={caption}
        columns={[
          { header: "Splitter", isTitle: true, cell: ({ address }) => <AddressChip address={address} label="Splitter" /> },
          { header: "Share", isNumber: true, cell: ({ shareBps }) => bpsText(shareBps) },
          {
            header: "Received",
            isNumber: true,
            cell: (splitter) => {
              const { totalReceived, totalShared } = newerOf(splitter, held.get(splitter.address));
              return (
                <>
                  <Amount asset={asset} isCompact value={totalReceived} />
                  <span className="block text-13 text-muted">
                    <Amount asset={asset} isCompact value={totalShared} /> sent here
                  </span>
                </>
              );
            },
          },
          {
            header: "Rest belongs to",
            cell: ({ address, beneficiary }) => (
              <>
                <AddressChip address={beneficiary} label="Beneficiary" />
                {transactionsOff === null && (
                  // It has its place from the start, so nothing jumps when the amount arrives.
                  <span className={cx("block text-13 text-muted", !held.has(address) && "invisible")}>
                    <Amount asset={asset} isCompact value={held.get(address)?.owed ?? 0n} /> to send
                  </span>
                )}
              </>
            ),
          },
          ...(transactionsOff === null ? [actions] : []),
        ]}
        isWide
        rowKey={({ address }) => address}
        rows={splitters}
      />
      <TransactionStatus state={state} />
    </div>
  );
}

/** What each button says once it is done, and why the contract can refuse it. */
const wordsFor = (symbol: string) => ({
  release: {
    done: "Released the funds",
    // The asset can refuse the transfer, for example because it has frozen the address of the distributor.
    texts: { TransferFailed: `This distributor can't receive ${symbol} right now. Its share waits in the splitter.` },
  },
  withdraw: {
    done: "Sent the rest",
    texts: {
      NothingToRelease: "Nothing waits for the beneficiary right now. New funds have to be released first.",
      TransferFailed: `The beneficiary can't receive ${symbol} right now. The rest waits in the splitter.`,
    },
  },
});

type Totals = Pick<Splitter, "totalReceived" | "totalShared"> | Held;

/** Both totals only grow, and every release adds to at least one of them. So the larger sum is the newer one. */
const sumOf = ({ totalReceived, totalShared }: Totals) => BigInt(totalReceived) + BigInt(totalShared);
const newerOf = (shown: Splitter, onChain: Held | undefined): Totals => (onChain !== undefined && sumOf(onChain) > sumOf(shown) ? onChain : shown);
