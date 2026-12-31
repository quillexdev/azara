// What the errors of the contracts mean, in the words of docs/08 section 13. Finding out which one
// happened needs viem, so that part is in lib/revert.ts, which only wallet code loads.
import type { distributorAbi, factoryAbi, splitterAbi } from "@azara/protocol/abi";
import type { ContractErrorName } from "viem";
import { WALLET_TEXT } from "./errors.ts";
import type { Explanation } from "./errors.ts";

/** Every custom error that a call of this site can meet. */
export type RevertName =
  | ContractErrorName<typeof distributorAbi>
  | ContractErrorName<typeof factoryAbi>
  | ContractErrorName<typeof splitterAbi>;

/** The words fit the most common call, claiming. Other calls can pass better ones to `useTransaction`. */
export const REVERT_TEXT: Record<RevertName, string> = {
  AlreadyClaimed: "This payout was already claimed.",
  WrongStatus: "This epoch isn't open for claims.",
  InvalidProof: "This payout doesn't match the epoch. Refresh the page and try again.",
  TransferFailed: "The receiving address rejected the transfer. Claim to another address instead.",
  SafeERC20FailedOperation: "The token contract rejected the transfer.",
  InvalidRecipient: "Funds can't be sent to this address. Choose another one.",
  ExceedsTotal: "This claim is larger than what is left in the epoch.",
  InsufficientFunds: "The distributor doesn't hold enough for this epoch.",
  NotPublisher: "Only the publisher of this distributor can do this.",
  NotAttester: "Only the attester of this distributor can do this.",
  NotAllowed: "This wallet isn't allowed to do this.",
  OwnableUnauthorizedAccount: "Only the issuer of this distributor can do this.",
  OwnableInvalidOwner: "The issuer can't be the zero address.",
  NotBeneficiary: "Only the beneficiary of this splitter can do this.",
  InvalidRoles: "The publisher and the attester must be two different addresses.",
  InvalidPolicy: "The new rules are missing.",
  InvalidProposal: "The contract didn't accept this proposal.",
  EpochPending: "Another epoch is still in progress.",
  RootMismatch: "The hashes don't match the proposal.",
  NothingScheduled: "No change is scheduled.",
  TooEarly: "The delay for this change hasn't passed yet.",
  AssetMismatch: "This contract pays out a token, so it doesn't accept ETH.",
  CannotRescueAsset: "The payout asset can't be withdrawn.",
  RenounceDisabled: "A distributor always needs an issuer.",
  ReentrancyGuardReentrantCall: "The contract is busy with another call. Try again.",
  InvalidConfig: "The contract didn't accept these settings. Check the times and addresses.",
  UnknownDistributor: "This address isn't an Azara distributor.",
  NothingToRelease: "There is nothing to release right now.",
};

/** Nobody has sent anything when somebody reads this. */
export const ASSET_REFUSES = "The payout asset refuses this transfer right now. You can try again until claims end.";

/**
 * Why a claim would fail that the page has only tried. The distributor names its own reasons. Any other one comes from
 * the payout asset, for example because its issuer has frozen an address or paused all transfers. ETH refuses nobody,
 * so there it is the receiving address.
 */
export function explainTriedClaim(name: string | null, isEther: boolean): Explanation {
  if (name !== null && isRevertName(name)) return explainRevert(name);
  return isEther ? explainRevert("TransferFailed") : { text: ASSET_REFUSES };
}

export function explainRevert(name: string | null, texts: Partial<Record<RevertName, string>> = {}): Explanation {
  if (name === null || !isRevertName(name)) return { text: WALLET_TEXT.refused };
  const text = texts[name] ?? REVERT_TEXT[name];
  return name === "TransferFailed" ? { text, action: "claim-to" } : { text };
}

function isRevertName(name: string): name is RevertName {
  return Object.hasOwn(REVERT_TEXT, name);
}
