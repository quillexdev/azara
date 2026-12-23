"use client";

import { Button } from "@/components/ui/button.tsx";
import { AlertIcon } from "@/components/ui/icons.tsx";
import { shortAddress } from "@/lib/address.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";

/** Opens the wallet dialog. Once a wallet is connected it shows its address. */
export function WalletButton() {
  const { address, isRestoring, isWrongNetwork } = useWallet();
  return (
    <Button
      aria-haspopup="dialog"
      className="text-15"
      isLoading={isRestoring && address === null}
      onClick={openWalletDialog}
      variant="secondary"
    >
      {address === null ? (
        "Connect wallet"
      ) : isWrongNetwork ? (
        <>
          <AlertIcon className="text-warn" />
          Wrong network
        </>
      ) : (
        <span className="font-mono">
          <span className="sr-only">Your wallet </span>
          {shortAddress(address)}
        </span>
      )}
    </Button>
  );
}
