"use client";

// What stands in the wallet dialog. Few visitors ever open it, so the page is there without this file.
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import type { TransitionStartFunction } from "react";
import type { Connector } from "wagmi";
import { SwitchNetworkButton } from "@/components/domain/transaction-status.tsx";
import { AddressChip } from "@/components/ui/address-chip.tsx";
import { ButtonLink } from "@/components/ui/button-link.tsx";
import { Button } from "@/components/ui/button.tsx";
import { AlertIcon, CheckIcon, CopyIcon, Spinner } from "@/components/ui/icons.tsx";
import { explainError, WALLET_TEXT } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";
import { useCopy } from "@/lib/use-copy.ts";
import { closeWalletDialog, connect, disconnect } from "@/lib/wallet.ts";
import type { loadWallets, Wallet } from "@/lib/wallet.ts";

export type Wallets = Awaited<ReturnType<typeof loadWallets>>;

/** The wallets of this browser. */
export function Choices({ wallets }: { wallets: Wallets }) {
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
      <p aria-live="polite" className="flex gap-2 text-15 empty:absolute">
        {waitingFor === null ? problem !== null && <Problem text={problem} /> : "Confirm in your wallet"}
      </p>
    </>
  );
}

/** Stands in an element that reads it out, and that takes no room while it is empty. */
function Problem({ text }: { text: string }) {
  return (
    <>
      <AlertIcon className="mt-0.5 size-4 text-danger" />
      <span>{text}</span>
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

type ConnectedProps = Wallet & {
  address: NonNullable<Wallet["address"]>;
  /** What is around the dialog says that the next page is on its way. */
  startLeaving: TransitionStartFunction;
};

export function ConnectedWallet({ address, name, isWrongNetwork, startLeaving }: ConnectedProps) {
  const router = useRouter();
  const [problem, setProblem] = useState<string | null>(null);

  const goTo = (page: Route) => (event: { preventDefault: () => void }) => {
    event.preventDefault();
    closeWalletDialog();
    startLeaving(() => { router.push(page); });
  };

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
        <ButtonLink href={PAGES.claim} onNavigate={goTo(PAGES.claim)} variant="secondary">
          Your payouts
        </ButtonLink>
        <ButtonLink href={PAGES.manage} onNavigate={goTo(PAGES.manage)} variant="secondary">
          Your distributors
        </ButtonLink>
      </div>
      <Button className="-ml-4 justify-self-start" onClick={() => void leave()} variant="quiet">
        Disconnect
      </Button>
      <p aria-live="polite" className="flex gap-2 text-15 empty:absolute">
        {problem !== null && <Problem text={problem} />}
      </p>
    </div>
  );
}
