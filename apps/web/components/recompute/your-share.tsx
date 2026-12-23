"use client";

import { useState } from "react";
import { Field, Input } from "@/components/ui/field.tsx";
import { readAddress, withChecksum } from "@/lib/address.ts";
import { amountText } from "@/lib/format.ts";
import type { Computation } from "@/lib/recompute/run.ts";
import { shareOf } from "@/lib/recompute/share.ts";
import type { Share } from "@/lib/recompute/share.ts";
import { useWallet } from "@/lib/wallet.ts";

const ADDRESS_LETTERS = 42;

/** What one address gets, out of the result that this browser has just computed. Only for a match. */
export function YourShare({ outcome }: { outcome: Computation }) {
  const { address: wallet } = useWallet();
  const [typed, setTyped] = useState<string | null>(null);
  const [isLeft, setIsLeft] = useState(false);
  const text = typed ?? (wallet === null ? "" : withChecksum(wallet));
  const { address, problem } = readAddress(text);
  // Nobody wants to hear about a mistake while still typing.
  const error = text.trim() !== "" && (isLeft || text.trim().length >= ADDRESS_LETTERS) ? problem : null;
  return (
    <div className="grid grid-cols-1 gap-3">
      <Field error={error} help="It stays in this browser." label="Look up an address in the result">
        {(control) => (
          <Input
            {...control}
            isMono
            onBlur={() => {
              setIsLeft(true);
            }}
            onChange={(event) => {
              setTyped(event.target.value);
              setIsLeft(false);
            }}
            placeholder="0x"
            spellCheck={false}
            value={text}
          />
        )}
      </Field>
      <p aria-live="polite" className="min-h-6 font-medium wrap-anywhere">
        {address !== null && shareText(shareOf(outcome.computed, address), outcome)}
      </p>
    </div>
  );
}

function shareText(share: Share | null, { facts }: Computation): string {
  if (share === null) return "This address has no payout in this epoch.";
  const amount = facts === null ? `${share.amount} in the smallest unit of the asset` : `${amountText(share.amount, facts.asset.decimals).exact} ${facts.asset.symbol}`;
  const token = facts?.token ?? null;
  if (share.average === null || token === null) return `Your share: ${amount}.`;
  return `Your share: ${amount}. Your average balance was ${amountText(share.average, token.decimals).short} ${token.symbol}.`;
}
