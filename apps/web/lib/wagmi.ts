// The connection to the visitor's wallet. It is heavy, so only lib/wallet.ts loads it, and only
// when somebody needs a wallet. See docs/08 section 14.
import type { Address, Hex } from "@azara/protocol";
import type { TypedDataDefinition } from "viem";
import { createConfig, http } from "wagmi";
import type { Connector } from "wagmi";
import {
  connect, disconnect, getConnection, getConnectors, reconnect, sendTransaction, signTypedData, switchChain,
  watchConnection, watchConnectors,
} from "wagmi/actions";
import { injected } from "wagmi/connectors/injected";
import { chain } from "./chain.ts";
import { settings } from "./config.ts";
import type { Outgoing } from "./transaction.ts";

/** For a wallet that only exists as `window.ethereum` and doesn't announce itself. */
const UNNAMED = "injected";
/** How long a wallet from an earlier visit has to announce itself. */
const ANNOUNCE_MS = 1_000;

// Wallets that announce themselves (EIP-6963) join the list by themselves. Nothing is stored,
// lib/wallet.ts remembers which wallet was used last.
const config = createConfig({
  chains: [chain],
  transports: { [chain.id]: http(settings.rpcUrl) },
  connectors: [
    injected({ target: () => ({ id: UNNAMED, name: "Browser wallet", provider: (window) => window?.ethereum }) }),
  ],
  storage: null,
});

export type Connected = { id: string; name: string; address: Address; chainId: number };

/** Calls back whenever a wallet connects, changes its account or network, or goes away (null). */
export function watchWallet(onChange: (wallet: Connected | null) => void): void {
  watchConnection(config, {
    onChange: ({ status, address, chainId, connector }) => {
      if (status === "connected") {
        onChange({ id: connector.id, name: connector.name, address: lowercase(address), chainId });
      } else if (status === "disconnected") {
        onChange(null);
      }
    },
  });
}

export function connectWallet(wallet: Connector): Promise<unknown> {
  return connect(config, { connector: wallet });
}

/** Connects the wallet of an earlier visit without asking, if it still allows that. */
export async function restoreWallet(id: string): Promise<void> {
  const wallet = getConnectors(config).find((connector) => connector.id === id) ?? (await announced(id));
  if (wallet !== null) await reconnect(config, { connectors: [wallet] });
}

function announced(id: string): Promise<Connector | null> {
  return new Promise((resolve) => {
    const finish = (wallet: Connector | null) => {
      clearTimeout(timer);
      stop();
      resolve(wallet);
    };
    const timer = setTimeout(finish, ANNOUNCE_MS, null);
    const stop = watchConnectors(config, {
      onChange: (connectors) => {
        const wallet = connectors.find((connector) => connector.id === id);
        if (wallet !== undefined) finish(wallet);
      },
    });
  });
}

export function disconnectWallet(): Promise<void> {
  return disconnect(config);
}

/** Adds the network to the wallet first when it doesn't know it. */
export async function switchNetwork(): Promise<void> {
  await switchChain(config, { chainId: chain.id });
}

/** Fails when the wallet is on another network, instead of sending there. */
export function sendWithWallet(account: Address, transaction: Outgoing): Promise<Hex> {
  return sendTransaction(config, { ...transaction, account, chainId: chain.id });
}

export function signWithWallet(account: Address, message: TypedDataDefinition): Promise<Hex> {
  const { connector } = getConnection(config);
  return signTypedData(config, { ...message, account, connector });
}

/** The wallets to choose from. `subscribe` and `read` fit useSyncExternalStore. */
export const wallets = {
  subscribe: (listener: () => void) => watchConnectors(config, { onChange: listener }),
  read: () => getConnectors(config),
  /** The unnamed one is only offered when no wallet has announced itself. */
  choose: (connectors: readonly Connector[]): readonly Connector[] => {
    const named = connectors.filter(({ id }) => id !== UNNAMED);
    if (named.length > 0) return named;
    return "ethereum" in window ? connectors : [];
  },
};

function lowercase(address: string): Address {
  return address.toLowerCase() as Address;
}
