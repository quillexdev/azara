"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import type { TransitionStartFunction } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { PageOnItsWay } from "@/components/ui/link.tsx";
import { SkeletonLines } from "@/components/ui/skeleton.tsx";
import { Toaster } from "@/components/ui/toaster.tsx";
import { closeWalletDialog, loadWallets, restoreLastWallet, useWallet } from "@/lib/wallet.ts";
import type { Wallet } from "@/lib/wallet.ts";
import type { Wallets } from "./wallet-content.tsx";

const loadContent = () => import("./wallet-content.tsx");
type Content = Awaited<ReturnType<typeof loadContent>> & { wallets: Wallets };
/** Stays when the dialog closes, so that it opens at once the next time. */
let content: Content | null = null;

/** The shell holds the only one. `openWalletDialog` opens it from anywhere. */
export function WalletDialog() {
  const wallet = useWallet();
  const [isLeaving, startLeaving] = useTransition();

  useEffect(() => {
    void restoreLastWallet();
    loadContent().catch(() => {
      // The dialog tries again when it opens, and says so if that fails too.
    });
  }, []);

  return (
    <>
      <Dialog
        isOpen={wallet.isDialogOpen}
        onClose={closeWalletDialog}
        title={wallet.address === null ? "Connect a wallet" : "Your wallet"}
      >
        <WalletContent startLeaving={startLeaving} wallet={wallet} />
        <Toaster />
      </Dialog>
      {/* The links in the dialog are gone once it is closed, so they can't say it. */}
      {isLeaving && <PageOnItsWay />}
    </>
  );
}

/** The list of wallets comes with wagmi, which is loaded now. */
function WalletContent({ wallet, startLeaving }: { wallet: Wallet; startLeaving: TransitionStartFunction }) {
  const [parts, setParts] = useState(content);
  const [hasFailed, setHasFailed] = useState(false);

  const load = useCallback(() => {
    Promise.all([loadContent(), loadWallets()]).then(
      ([loaded, wallets]) => {
        content = { ...loaded, wallets };
        setParts(content);
      },
      () => {
        setHasFailed(true);
      },
    );
  }, []);
  useEffect(load, [load]);

  if (parts !== null) {
    const { Choices, ConnectedWallet, wallets } = parts;
    return wallet.address === null ? <Choices wallets={wallets} /> : <ConnectedWallet {...wallet} address={wallet.address} startLeaving={startLeaving} />;
  }
  if (!hasFailed) return <SkeletonLines count={2} label="Looking for wallets" />;
  return (
    <div className="grid justify-items-start gap-4" role="alert">
      <p>We couldn&apos;t load the list of wallets.</p>
      <Button
        onClick={() => {
          setHasFailed(false);
          load();
        }}
        variant="secondary"
      >
        Try again
      </Button>
    </div>
  );
}
