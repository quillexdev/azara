"use client";

// What the site knows about the visitor's wallet. This part is small and on every page. wagmi is
// loaded once somebody opens the wallet dialog, sends something, or comes back to a browser in
// which a wallet was connected before.
import type { Address, Hex } from "@azara/protocol";
import { useSyncExternalStore } from "react";
import type { TypedDataDefinition } from "viem";
import type { Connector } from "wagmi";
import { settings } from "./config.ts";
import { explainWallet, WALLET_TEXT, WalletError } from "./errors.ts";
import type { Outgoing } from "./transaction.ts";
import type * as WagmiModule from "./wagmi.ts";
import type { Connected } from "./wagmi.ts";

type State = {
  wallet: Connected | null;
  /** True while a wallet from an earlier visit is being looked up. */
  isRestoring: boolean;
  isDialogOpen: boolean;
};

const START: State = { wallet: null, isRestoring: false, isDialogOpen: false };
/** Remembers in this browser which wallet was used last, and nothing else about it. */
const LAST_WALLET = "azara_wallet";

let state = START;
const listeners = new Set<() => void>();

function change(changes: Partial<State>): void {
  state = { ...state, ...changes };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type Wagmi = typeof WagmiModule;
let loading: Promise<Wagmi> | null = null;

function loadWagmi(): Promise<Wagmi> {
  loading ??= import("./wagmi.ts").then(
    (wagmi) => {
      wagmi.watchWallet((wallet) => {
        change({ wallet });
        remember(wallet?.id ?? null);
      });
      return wagmi;
    },
    (error: unknown) => {
      loading = null; // the next click tries again
      throw error;
    },
  );
  return loading;
}

export type Wallet = {
  /** Lowercase. Null while no wallet is connected. */
  address: Address | null;
  /** For example `MetaMask`. */
  name: string | null;
  /** Nothing can be sent until the wallet is on the network of this site. */
  isWrongNetwork: boolean;
  isRestoring: boolean;
  isDialogOpen: boolean;
};

export function useWallet(): Wallet {
  const { wallet, isRestoring, isDialogOpen } = useSyncExternalStore(
    subscribe,
    () => state,
    () => START,
  );
  return {
    address: wallet?.address ?? null,
    name: wallet?.name ?? null,
    isWrongNetwork: wallet !== null && wallet.chainId !== settings.chainId,
    isRestoring,
    isDialogOpen,
  };
}

/** Shows the wallets to choose from, or the connected one. */
export function openWalletDialog(): void {
  change({ isDialogOpen: true });
}

export function closeWalletDialog(): void {
  change({ isDialogOpen: false });
}

/** Runs once per visit. It does nothing for somebody who has never connected a wallet here. */
export async function restoreLastWallet(): Promise<void> {
  const id = lastWallet();
  if (id === null || loading !== null) return;
  change({ isRestoring: true });
  try {
    await (await loadWagmi()).restoreWallet(id);
  } catch (error) {
    console.error("the wallet could not be restored:", error);
  } finally {
    change({ isRestoring: false });
  }
}

/** The functions below fail with a WalletError, which `explainError` turns into words. */
async function withWagmi<T>(action: (wagmi: Wagmi) => Promise<T>): Promise<T> {
  try {
    return await action(await loadWagmi());
  } catch (error) {
    throw new WalletError(explainWallet(error), null, { cause: error });
  }
}

/** What the dialog needs to list the wallets of this browser. */
export async function loadWallets(): Promise<Wagmi["wallets"]> {
  return (await loadWagmi()).wallets;
}

export function connect(wallet: Connector): Promise<unknown> {
  return withWagmi((wagmi) => wagmi.connectWallet(wallet));
}

export function disconnect(): Promise<void> {
  return withWagmi((wagmi) => wagmi.disconnectWallet());
}

export function switchNetwork(): Promise<void> {
  return withWagmi((wagmi) => wagmi.switchNetwork());
}

/** Asks for an EIP-712 signature. That costs nothing and sends nothing. */
export function signTyped(message: TypedDataDefinition): Promise<Hex> {
  return withWagmi((wagmi) => wagmi.signWithWallet(connectedAddress(), message));
}

/** For lib/use-transaction.ts: the account that pays, and how to send with it. */
export async function getSender() {
  const wagmi = await loadWagmi();
  const account = connectedAddress();
  return {
    account,
    send: (transaction: Outgoing) => wagmi.sendWithWallet(account, transaction),
  };
}

function connectedAddress(): Address {
  if (state.wallet === null) throw new WalletError({ text: WALLET_TEXT.noWallet });
  if (state.wallet.chainId !== settings.chainId) {
    throw new WalletError({ text: WALLET_TEXT.wrongNetwork, action: "switch-network" });
  }
  return state.wallet.address;
}

function lastWallet(): string | null {
  try {
    return localStorage.getItem(LAST_WALLET);
  } catch {
    return null; // storage is switched off in this browser
  }
}

function remember(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(LAST_WALLET);
    else localStorage.setItem(LAST_WALLET, id);
  } catch {
    // Storage is switched off. The wallet has to be connected again next time.
  }
}
