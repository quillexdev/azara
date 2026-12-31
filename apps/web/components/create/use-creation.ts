"use client";

import { bytesToHex } from "@azara/protocol";
import type { Address, Hex } from "@azara/protocol";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { settings } from "@/lib/config.ts";
import { explainError, WALLET_TEXT, WalletError } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { PAGES } from "@/lib/pages.ts";
import type { Creation } from "@/lib/policy-form/create.ts";
import { changeDraft, NO_DRAFT, readDraft, useDraft } from "@/lib/policy-form/draft.ts";
import type { Sent } from "@/lib/policy-form/draft.ts";
import { publishPolicy } from "@/lib/policy-form/publish.ts";
import type { TransactionState } from "@/lib/transaction.ts";
import { useSite } from "@/lib/use-site.ts";
import { useTransaction } from "@/lib/use-transaction.ts";
import { getSender } from "@/lib/wallet.ts";

const LOOK_EVERY_MS = 5_000;
/** Five minutes. Whatever takes longer is found when the page is loaded again. */
const MOST_LOOKS = 60;

/** viem comes along with the last click. */
async function loadCreation() {
  const [{ publicClient }, creation] = await Promise.all([import("@/lib/chain.ts"), import("@/lib/policy-form/creation.ts")]);
  return { client: publicClient, ...creation };
}

/** The entries have done their work. What stays is the way to the new distributor. */
function finish(sent: Sent, splitter: Address | null, hash: Hex | null): void {
  changeDraft(() => ({
    ...NO_DRAFT, sent: { ...sent, isCreated: true, hash, splitter: sent.splitter === null ? null : { ...sent.splitter, address: splitter } },
  }));
}

/** An answer that got lost, or a page that was closed too early, must never lead to a second distributor. */
async function finishEarlier(sent: Sent): Promise<boolean> {
  const { client, isCreated } = await loadCreation();
  if (!(await isCreated(client, settings.factory, sent.distributor))) return false;
  finish(sent, null, null);
  return true;
}

/** From the last click to the new contract. */
export function useCreation() {
  const { entries, salt, sent } = useDraft();
  const { transactionsOff } = useSite();
  const { state, isBusy, send, reset } = useTransaction();
  const [isCreating, setIsCreating] = useState(false);
  const [problem, setProblem] = useState<Explanation | null>(null);

  // A failure without a hash means that nothing has left the wallet.
  const mayArrive = sent?.isCreated === false && !isCreating && (state.step !== "failed" || state.hash !== null);
  useQuery({
    queryKey: ["created", sent?.distributor],
    queryFn: () => (sent === null ? false : finishEarlier(sent)),
    enabled: mayArrive && transactionsOff === null,
    refetchInterval: ({ state: { data, dataUpdateCount } }) => (data === true || dataUpdateCount >= MOST_LOOKS ? false : LOOK_EVERY_MS),
  });

  async function create(creation: Creation) {
    if (isCreating) return;
    setIsCreating(true);
    setProblem(null);
    reset();
    try {
      const { account } = await getSender();
      if (sent !== null && (await finishEarlier(sent))) return;
      const policyHash = await publishPolicy(creation.policy);
      // The wallet may only be asked for what the page still shows by then, the owner included.
      if (readDraft().entries !== entries || (await getSender()).account !== account) throw new WalletError({ text: WALLET_TEXT.changedMeanwhile });

      const { client, createCall, createdIn, predictDistributor } = await loadCreation();
      const { asset, owner, splitter } = creation;
      const nextSalt = salt ?? bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
      const call = createCall(settings.factory, creation, policyHash, nextSalt);
      const distributor = await predictDistributor(client, account, call);
      // Without an address the call would fail, and `send` finds out why.
      const next: Sent | null = distributor === null
        ? null
        : { distributor, asset, owner, splitter: splitter === null ? null : { ...splitter, address: null }, isCreated: false, hash: null };
      changeDraft((draft) => ({ ...draft, salt: nextSalt, sent: next ?? draft.sent }));

      // Here the next heading says it, and a message would cover the address on a phone. Whoever has left still gets one.
      const receipt = await send(call, { done: () => (window.location.pathname === PAGES.create ? null : "Distributor created") });
      const created = receipt === null ? null : createdIn(receipt, settings.factory);
      if (receipt !== null && next !== null && created !== null) {
        finish({ ...next, distributor: created.distributor }, created.splitter, receipt.transactionHash);
      }
    } catch (error) {
      setProblem(explainError(error));
    } finally {
      setIsCreating(false);
    }
  }

  const shown: TransactionState = problem === null ? state : { step: "failed", hash: null, explanation: problem };
  return {
    create,
    isCreating,
    /** The rules go to the server before the wallet is asked for anything. */
    isPublishing: isCreating && !isBusy && state.step === "idle",
    /** The page was loaded again after the wallet had been asked, so nobody knows yet whether it was confirmed. */
    isLookingForEarlier: mayArrive && state.step === "idle",
    state: shown,
  };
}
