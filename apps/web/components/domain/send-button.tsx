"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button.tsx";
import { WALLET_TEXT } from "@/lib/errors.ts";
import { useSite } from "@/lib/use-site.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";
import { SwitchNetworkButton } from "./transaction-status.tsx";

/**
 * A button that needs the wallet. It says why nothing can be sent at the moment, and as long as no
 * wallet is connected, or one on another network, it does something about that first.
 */
export function SendButton({ disabledReason, ...rest }: ComponentProps<typeof Button>) {
  const { transactionsOff } = useSite();
  const { address, isWrongNetwork } = useWallet();
  const reason = transactionsOff ?? disabledReason ?? null;
  if (reason !== null) return <Button {...rest} disabledReason={reason} />;
  if (address === null) return <Button onClick={openWalletDialog}>Connect wallet</Button>;
  if (!isWrongNetwork) return <Button {...rest} />;
  return (
    <div className="grid justify-items-start gap-2">
      <SwitchNetworkButton />
      <p className="text-15 text-muted">{WALLET_TEXT.wrongNetwork}</p>
    </div>
  );
}
