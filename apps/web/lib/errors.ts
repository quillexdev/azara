// What the site says when something goes wrong, for every code of docs/08 section 13. Every page loads
// this file. So the texts that only some of them need have files of their own: revert-text.ts for the
// errors of the contracts, and hold-text.ts for periods on hold.
import type { Hex } from "@azara/protocol";
import type { ConfigResponse, PreflightReason } from "@azara/protocol/api";
import type { ApiCode } from "@azara/protocol/errors";
import type { Settings } from "./config.ts";
import { countOf } from "./format.ts";
import { NETWORK } from "./network.ts";

/** `UNREACHABLE` means no answer in time, `BAD_ANSWER` one that doesn't have the agreed shape. */
export type ApiErrorCode = ApiCode | "UNREACHABLE" | "BAD_ANSWER";

export type ApiErrorDetails = {
  /** Which rule a token breaks. Only for TOKEN_NOT_ELIGIBLE. */
  reason?: string | undefined;
  requestId?: string | undefined;
  /** Seconds to wait. Only for RATE_LIMITED. */
  retryAfter?: number | undefined;
};

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly details: ApiErrorDetails;

  constructor(code: ApiErrorCode, message: string, details: ApiErrorDetails = {}, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApiError";
    this.code = code;
    this.details = details;
  }
}

export type Explanation = {
  text: string;
  /** What would help. The component that shows the text decides how to offer it. */
  action?: "retry" | "switch-network" | "claim-to";
};

export const CANNOT_LOAD = "We can't load this right now. Your funds aren't affected.";
export const NOT_FOUND = "We couldn't find that page.";
export const NO_DISTRIBUTOR = "There is no distributor at this address.";
export const NO_EPOCH = "This epoch doesn't exist.";
export const CONTRACTS_NOT_LIVE = "Contracts aren't live on this network yet.";
export const SETTINGS_MISMATCH = "This site's settings don't match its server. Don't send any funds.";
export const CHAIN_SILENT = "Your browser can't reach the chain right now, so there is nothing to compare with.";
export const COPY_REFUSED = "Your browser didn't allow copying. Select the text and copy it yourself.";

type Contracts = Pick<Settings, "factory" | "chainId">;

/** Why nothing can be sent now, whatever it is. Null when nothing is in the way. */
export function whyNothingIsSent(
  server: Contracts & Pick<ConfigResponse, "contractsReady">, build: Contracts & Pick<Settings, "olderFactories">,
): string | null {
  // Both have to name the same contracts, or funds could go to a wrong address.
  if (server.factory !== build.factory || server.chainId !== build.chainId) return SETTINGS_MISMATCH;
  // The distributors of an older factory don't wait for the next one. Only new ones do, see the last step of /create.
  return server.contractsReady || build.olderFactories.length > 0 ? null : CONTRACTS_NOT_LIVE;
}

function unknown(requestId?: string): Explanation {
  return { text: requestId === undefined ? "Something went wrong." : `Something went wrong. Reference: ${requestId}` };
}

// --------------------------------------------------------------- API

export const PREFLIGHT_TEXT: Record<PreflightReason, string> = {
  NOT_ERC20: "This address isn't an ERC-20 token.",
  CAPACITY: "This token has more transfers than one epoch can hold.",
  BALANCES_DONT_RECONCILE: "This token changes balances without transfer events, so shares can't be computed.",
};

/** Why a file is of no use to a contract that holds only the hash of its rules. */
export const POLICY_FILE_TEXT = {
  missing: "Choose the file first.",
  notRules: "This file doesn't hold the rules of a distributor.",
  otherRules: "This file holds other rules. Their hash isn't the one in the contract.",
} as const;

/** The API answers 503 for a token while it goes on reading. */
export const STILL_READING = "Azara is still reading this token's history. Try again in a few minutes.";

/** For whatever `lib/api.ts` and the wallet throw, and any other error a page runs into. */
export function explainError(error: unknown): Explanation {
  if (error instanceof WalletError) return error.explanation;
  if (!(error instanceof ApiError)) return unknown();
  const { reason, requestId, retryAfter } = error.details;
  switch (error.code) {
    case "UNREACHABLE":
    case "BAD_ANSWER":
    case "UPSTREAM_UNAVAILABLE":
      return { text: CANNOT_LOAD, action: "retry" };
    case "NOT_FOUND":
      return { text: NOT_FOUND };
    case "DISTRIBUTOR_NOT_FOUND":
      return { text: NO_DISTRIBUTOR };
    case "EPOCH_NOT_FOUND":
      return { text: NO_EPOCH };
    case "PAYOUT_NOT_FOUND":
      return { text: "This address has no payout in this epoch." };
    case "LEDGER_NOT_FOUND":
      return { text: "Azara doesn't have the ledger of this epoch." };
    case "POLICY_INVALID":
      return { text: "The server didn't accept these rules. Check every address and amount." };
    case "TOKEN_NOT_ELIGIBLE":
      return { text: isPreflightReason(reason) ? PREFLIGHT_TEXT[reason] : "This token can't be used to compute shares." };
    case "SIGNATURE_INVALID":
      return { text: "The signature doesn't belong to the issuer of this distributor." };
    case "SIGNATURE_EXPIRED":
      return { text: "The signature has expired. Sign again. If that doesn't help, check the clock of this device.", action: "retry" };
    case "NOT_OWNER":
      return { text: "Only the issuer of this distributor can do this." };
    case "RETRY_NOT_ALLOWED":
      return { text: "This period can't be proposed again." };
    case "RATE_LIMITED":
      return {
        text: `Too many requests. Try again in ${retryAfter === undefined ? "a minute" : countOf(retryAfter, "second")}.`,
        action: "retry",
      };
    case "BAD_REQUEST":
    case "INTERNAL":
      return unknown(requestId);
  }
}

function isPreflightReason(reason: string | undefined): reason is PreflightReason {
  return reason !== undefined && Object.hasOwn(PREFLIGHT_TEXT, reason);
}

// ------------------------------------------------ wallet and contracts

export const WALLET_TEXT = {
  declined: "You declined the request. Nothing was sent.",
  wrongNetwork: `Switch to ${NETWORK} to continue.`,
  noWallet: "Connect a wallet to continue.",
  walletFailed: "Your wallet couldn't send this transaction.",
  networkDown: "We can't reach the network right now. Nothing was sent.",
  /** The hash is known, so the explorer can tell what the site can't. */
  notConfirmedYet: "The network hasn't confirmed this transaction yet. Look it up before you try again.",
  replaced: "This transaction was replaced in your wallet.",
  failedOnChain: "The transaction failed on chain, so nothing changed. The network still charged for gas.",
  refused: "The contract refused this transaction. Nothing was sent.",
  /** The hash that the server computed from the uploaded rules isn't the one computed here. */
  otherRules: "The server stored different rules from the ones you entered. Nothing was sent.",
  /** Between the click and the wallet lies an upload, and people go on typing. */
  changedMeanwhile: "The entries have changed in the meantime, so nothing was sent. Check them and try again.",
  /** One of many claims in a transaction that worked, and the contract has no reason against it. */
  notClaimed: "This claim didn't go through. Try again.",
} as const;

/** What gas costs is an estimate. The smallest amounts only have a limit instead of a number, such as `<0.000001`. */
export function aboutGas(gas: string): string {
  return gas.startsWith("<") ? `less than ${gas.slice(1)} ETH` : `about ${gas} ETH`;
}

export function gasText(gas: string): string {
  return `You need ${aboutGas(gas)} for gas.`;
}

export function notEnoughText(value: string, symbol = "ETH"): string {
  return `This wallet holds less than the ${value} ${symbol} you want to send.`;
}

/** Something between this site, the wallet and the chain went wrong, already put into words. */
export class WalletError extends Error {
  readonly explanation: Explanation;
  /** Set once the transaction has left the wallet, because it may still be on its way. */
  readonly hash: Hex | null;

  constructor(explanation: Explanation, hash: Hex | null = null, options?: ErrorOptions) {
    super(explanation.text, options);
    this.name = "WalletError";
    this.explanation = explanation;
    this.hash = hash;
  }
}

const DECLINED_CODE = 4001;
const WRONG_NETWORK = ["ChainMismatchError", "ConnectorChainMismatchError"];
const NOT_CONNECTED = ["ConnectorNotConnectedError", "ConnectorAccountNotFoundError"];

/**
 * For whatever a wallet throws when it is asked to connect, to switch, to sign or to send. It goes
 * by names and codes, so that this file stays free of viem.
 */
export function explainWallet(error: unknown): Explanation {
  if (error instanceof WalletError) return error.explanation;
  for (let cause = error; cause instanceof Object; cause = (cause as { cause?: unknown }).cause) {
    const { code, name } = cause as { code?: unknown; name?: unknown };
    if (code === DECLINED_CODE || name === "UserRejectedRequestError") return { text: WALLET_TEXT.declined };
    if (WRONG_NETWORK.includes(String(name))) return { text: WALLET_TEXT.wrongNetwork, action: "switch-network" };
    if (NOT_CONNECTED.includes(String(name))) return { text: WALLET_TEXT.noWallet };
  }
  return { text: WALLET_TEXT.walletFailed };
}
