"use client";

import type { Address, Hex } from "@azara/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { Claim, Refusal } from "@/lib/claims/claims.ts";
import { CLAIMS_PER_TRANSACTION, payoutKey } from "@/lib/claims/payouts.ts";
import type { Payout } from "@/lib/claims/payouts.ts";
import { WALLET_TEXT, WalletError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { countOf } from "@/lib/format.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { useSite } from "@/lib/use-site.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { useWallet } from "@/lib/wallet.ts";

const CHECK_AGAIN_MS = 30_000;

/** viem comes along only when there is something to claim, and so does the window for payouts that need another address. */
async function loadClaims() {
  const [{ publicClient }, claims, { ClaimElsewhere }] = await Promise.all([
    import("@/lib/chain.ts"), import("@/lib/claims/claims.ts"), import("./claim-elsewhere.tsx"),
  ]);
  return { client: publicClient, ClaimElsewhere, ...claims };
}

/** Tells the page that these payouts are paid, by which transaction, and where the money went if not to the recipient. */
export type Settle = (payouts: readonly Payout[], transaction: Hex | null, sentTo?: Address) => void;

/**
 * Checks payouts against the chain while they are on the page, and claims all that pass. `onClaimed`
 * gets the ones that a receipt has proven, or without a transaction those that somebody else claimed.
 */
export function useClaims(account: Address, payouts: readonly Payout[], onClaimed: Settle) {
  const { address: wallet } = useWallet();
  const { transactionsOff } = useSite();
  const { state, isBusy, send, reset } = useTransaction();
  const [isClaiming, setIsClaiming] = useState(false);
  const [progress, setProgress] = useState({ transaction: 0, of: 0 });
  const [failed, setFailed] = useState<readonly Refusal[]>([]);
  const [problem, setProblem] = useState<Explanation | null>(null);

  const check = useQuery({
    queryKey: ["claims", account, wallet, payouts.map(payoutKey)],
    queryFn: async () => {
      try {
        const { client, ClaimElsewhere, checkClaims, costOf } = await loadClaims();
        const { ready, claimed, refused } = await checkClaims(client, account, payouts);
        onClaimed(claimed, null);
        // Nobody has to connect a wallet to see what a claim costs.
        return { refused, cost: await costOf(client, wallet ?? account, account, ready).catch(() => null), ClaimElsewhere };
      } catch (error) {
        throw new WalletError({ text: WALLET_TEXT.networkDown, action: "retry" }, null, { cause: error });
      }
    },
    enabled: transactionsOff === null && payouts.length > 0,
    // A long list takes many requests. It is checked when it changes and once more before it is sent.
    refetchInterval: payouts.length <= CLAIMS_PER_TRANSACTION ? CHECK_AGAIN_MS : false,
    // The numbers stay while a changed list is checked.
    placeholderData: (earlier) => earlier,
  });

  async function claimAll() {
    if (isClaiming) return;
    setIsClaiming(true);
    setFailed([]);
    setProblem(null);
    reset();
    try {
      const { client, checkClaims, batchesOf, claimAll: allOf, claimedIn, wasFirst } = await loadClaims();
      // Much can happen between the last check and the click.
      const { ready, claimed, refused } = await checkClaims(client, account, payouts);
      onClaimed(claimed, null);
      const known = new Set(check.data?.refused.map(({ payout }) => payoutKey(payout)));
      const leftOut = [...claimed.map(wasFirst), ...refused.filter(({ payout }) => !known.has(payoutKey(payout)))];
      setFailed(leftOut);
      const batches = batchesOf(ready);
      const missing: Claim[] = [];
      for (const [index, batch] of batches.entries()) {
        setProgress({ transaction: index + 1, of: batches.length });
        // The last one also counts what was left out. Together, the numbers then agree with the list of what didn't go through.
        const of = batch.length + (index === batches.length - 1 ? leftOut.length : 0);
        const receipt = await send(allOf(client, account, batch), { done: (sent) => claimedText(claimedIn(sent, account).size, of) });
        if (receipt === null) break;
        const paid = claimedIn(receipt, account);
        onClaimed(batch.filter((claim) => paid.has(payoutKey(claim))), receipt.transactionHash);
        missing.push(...batch.filter((claim) => !paid.has(payoutKey(claim))));
      }
      if (missing.length === 0) return;
      // Without an answer there is no reason to name, but the receipt has shown that they weren't paid.
      const now = await checkClaims(client, account, missing).catch(() => ({ ready: missing, claimed: [], refused: [] }));
      onClaimed(now.claimed, null);
      setFailed([
        ...leftOut, ...now.claimed.map(wasFirst), ...now.refused,
        ...now.ready.map((payout) => ({ payout, explanation: { text: WALLET_TEXT.notClaimed } })),
      ]);
    } catch (error) {
      console.error("the claims could not be checked:", error);
      setProblem({ text: WALLET_TEXT.networkDown });
    } finally {
      setIsClaiming(false);
      void check.refetch();
    }
  }

  const isPreparing = isClaiming && !isBusy;
  return {
    /** Undefined until the chain has answered for the first time. */
    checked: check.data,
    checkError: check.data === undefined ? check.error : null,
    checkAgain: () => void check.refetch(),
    claimAll,
    isClaiming,
    progress,
    /** Each payout that the last click was meant for and didn't pay. */
    failed,
    state: problem !== null ? failedWith(problem) : isPreparing ? CHECKING : state,
  };
}

const CHECKING: TransactionState = { step: "checking" };
const failedWith = (explanation: Explanation): TransactionState => ({ step: "failed", hash: null, explanation });

function claimedText(count: number, of: number): string | null {
  if (count === 0) return null;
  return count === of ? `Claimed ${countOf(count, "payout")}` : `Claimed ${count} of ${countOf(of, "payout")}`;
}
