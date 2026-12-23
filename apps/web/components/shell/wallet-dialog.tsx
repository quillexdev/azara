"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Connector } from "wagmi";
import { SwitchNetworkButton } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { CheckIcon, CopyIcon, Spinner } from "@/components/ui/icons.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { explainError, WALLET_TEXT } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";
import { useCopy } from "@/lib/use-copy.ts";
import { closeWalletDialog, connect, disconnect, loadWallets, restoreLastWallet, useWallet } from "@/lib/wallet.ts";
import type { Wallet } from "@/lib/wallet.ts";

type Wallets = Awaited<ReturnType<typeof loadWallets>>;

/** The shell holds the only one. `openWalletDialog` opens it from anywhere. */
export function WalletDialog() {
  const wallet = useWallet();

  useEffect(() => {
    void restoreLastWallet();
  }, []);

  return (
    <Dialog
      isOpen={wallet.isDialogOpen}
      onClose={closeWalletDialog}
      title={wallet.address === null ? "Connect a wallet" : "Your wallet"}
    >
      {wallet.address === null ? <FindWallets /> : <ConnectedWallet {...wallet} address={wallet.address} />}
    </Dialog>
  );
}

/** The list comes with wagmi, which is loaded now. */
function FindWallets() {
  const [wallets, setWallets] = useState<Wallets | null>(null);
  const [hasFailed, setHasFailed] = useState(false);

  const find = useCallback(() => {
    loadWallets().then(setWallets, () => {
      setHasFailed(true);
    });
  }, []);
  useEffect(find, [find]);

  if (wallets !== null) return <Choices wallets={wallets} />;
  if (!hasFailed) return <SkeletonLines count={2} label="Looking for wallets" />;
  return (
    <div className="grid justify-items-start gap-4" role="alert">
      <p>We couldn&apos;t load the list of wallets.</p>
      <Button
        onClick={() => {
          setHasFailed(false);
          find();
        }}
        variant="secondary"
      >
        Try again
      </Button>
    </div>
  );
}

function Choices({ wallets }: { wallets: Wallets }) {
  const connectors = useSyncExternalStore(wallets.subscribe, wallets.read, wallets.read);
  const choices = wallets.choose(connectors);
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const choose = async (wallet: Connector) => {
    setWaitingFor(wallet.uid);
    setProblem(null);
    try {
      await connect(wallet);
      closeWalletDialog();
    } catch (error) {
      setProblem(explainError(error).text);
    } finally {
      setWaitingFor(null);
    }
  };

  if (choices.length === 0) return <NoWallet />;
  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {choices.map((wallet) => (
          <li key={wallet.uid}>
            <button
              aria-disabled={waitingFor !== null || undefined}
              className="flex min-h-14 w-full items-center gap-3 text-left font-medium hover:text-leaf"
              onClick={() => {
                if (waitingFor === null) void choose(wallet);
              }}
              type="button"
            >
              {wallet.icon !== undefined && (
                <img alt="" className="size-7 rounded-control" height={28} src={wallet.icon.trim()} width={28} />
              )}
              <span className="min-w-0 flex-1">{wallet.name}</span>
              {waitingFor === wallet.uid && <Spinner />}
            </button>
          </li>
        ))}
      </ul>
      <p aria-live="polite" className="text-15 empty:absolute">
        {waitingFor === null ? problem : "Confirm in your wallet"}
      </p>
    </>
  );
}

function NoWallet() {
  const { copied, copy } = useCopy(window.location.href);
  return (
    <div className="grid justify-items-start gap-4">
      <div className="grid gap-1">
        <p className="font-medium">No wallet found.</p>
        <p>Install a wallet extension, or open this page in your wallet&apos;s browser.</p>
      </div>
      <Button onClick={copy} variant="secondary">
        {copied ? <CheckIcon /> : <CopyIcon />}
        <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
      </Button>
    </div>
  );
}

function ConnectedWallet({ address, name, isWrongNetwork }: Wallet & { address: NonNullable<Wallet["address"]> }) {
  const [problem, setProblem] = useState<string | null>(null);

  const leave = async () => {
    try {
      await disconnect();
      closeWalletDialog();
    } catch (error) {
      setProblem(explainError(error).text);
    }
  };

  return (
    <div className="grid gap-4">
      <div>
        <p className="text-15 text-muted">{name}</p>
        <AddressChip address={address} isFull label="Your address" />
      </div>
      {isWrongNetwork && (
        <div className="grid gap-3 border-t border-line pt-4">
          <p className="text-warn">{WALLET_TEXT.wrongNetwork}</p>
          <SwitchNetworkButton />
        </div>
      )}
      <div className="grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
        <ButtonLink href={PAGES.claim} onClick={closeWalletDialog} variant="secondary">
          Your payouts
        </ButtonLink>
        <ButtonLink href={PAGES.manage} onClick={closeWalletDialog} variant="secondary">
          Your distributors
        </ButtonLink>
      </div>
      <Button className="-ml-4 justify-self-start" onClick={() => void leave()} variant="quiet">
        Disconnect
      </Button>
      <p aria-live="polite" className="text-15 text-danger empty:absolute">
        {problem}
      </p>
    </div>
  );
}
