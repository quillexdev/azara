"use client";

import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button.tsx";
import { WALLET_TEXT } from "@/lib/errors.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { useSite } from "@/lib/use-site.ts";
import { openWalletDialog, useWallet } from "@/lib/wallet.ts";
import { SwitchNetworkButton, TransactionStatus } from "./transaction-status.tsx";

type Props = ComponentProps<typeof Button> & {
  /** Where the transaction is, to be shown right below. Without it, the page shows that somewhere else. */
  state?: TransactionState;
};

/**
 * A button that needs the wallet. It says why nothing can be sent at the moment, and as long as no
 * wallet is connected, or one on another network, it does something about that first.
 */
export function SendButton({ state, ...rest }: Props) {
  if (state === undefined) return <Sender {...rest} />;
  return (
    <div className="grid justify-items-start gap-3">
      <Sender {...rest} />
      <TransactionStatus state={state} />
    </div>
  );
}

function Sender({ disabledReason, ...rest }: ComponentProps<typeof Button>) {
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
