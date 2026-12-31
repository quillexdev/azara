// The payouts of one address, as the claim page shows them. Nothing here asks the chain, see
// claims.ts for that.
import type { AccountPayoutsResponse, Asset, PayoutStatus } from "@azara/protocol/api";

export type Payout = AccountPayoutsResponse["items"][number];

export type PayoutGroups = Record<PayoutStatus, Payout[]>;

/** The first page of every group, as the API sends it. */
export type FirstPages = Record<PayoutStatus, AccountPayoutsResponse>;

/** `Claim all` has to know everything that can be claimed, so those come in the largest pages there are. */
export const PAGE_SIZE: Readonly<Record<PayoutStatus, number>> = { claimable: 100, upcoming: 20, claimed: 20, expired: 20 };

/** One transaction holds this many claims, so that it always fits into a block. */
export const CLAIMS_PER_TRANSACTION = 40;

const LAST_DAYS = 7 * 86_400;

export function payoutKey({ distributor, epochId }: Pick<Payout, "distributor" | "epochId">): string {
  return `${distributor}/${epochId}`;
}

export type Total = { asset: Asset; amount: bigint };

/** One sum for each asset. Two tokens can carry the same symbol, so what counts is the address. */
export function totalsOf(payouts: readonly Payout[]): Total[] {
  const totals = new Map<string, Total>();
  for (const { asset, amount } of payouts) {
    totals.set(asset.address, { asset, amount: (totals.get(asset.address)?.amount ?? 0n) + BigInt(amount) });
  }
  return [...totals.values()].sort((a, b) => (a.asset.address < b.asset.address ? -1 : 1));
}

export function countDistributors(payouts: readonly Payout[]): number {
  return new Set(payouts.map(({ distributor }) => distributor)).size;
}

/** Time to say what happens to a payout that nobody claims. */
export function isEnding({ expiresAt }: Payout, now: number): boolean {
  return expiresAt !== null && expiresAt - now <= LAST_DAYS;
}

/** The payout that runs out first comes first. */
export function byExpiry(payouts: readonly Payout[]): Payout[] {
  return [...payouts].sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || (payoutKey(a) < payoutKey(b) ? -1 : 1));
}

/**
 * Adds payouts to those that this visit has seen being claimed. `claim` comes from a receipt. The
 * chain itself only tells that a payout is claimed, so another look at it must not take that away.
 */
export function addClaimed(known: ReadonlyMap<string, Payout>, payouts: readonly Payout[], claim: Payout["claim"]): ReadonlyMap<string, Payout> {
  const added = payouts.map((payout) => {
    const key = payoutKey(payout);
    return [key, { ...payout, status: "claimed", claim: claim ?? known.get(key)?.claim ?? null }] as const;
  });
  return new Map([...known, ...added]);
}

/**
 * The API is always some seconds behind the chain. So whatever this visit has seen being claimed
 * is taken out of the other groups and heads the claimed ones, until the API says the same.
 */
export function withClaimed(groups: PayoutGroups, claimed: ReadonlyMap<string, Payout>): PayoutGroups {
  const known = new Set(groups.claimed.map(payoutKey));
  const isOpen = (payout: Payout) => !claimed.has(payoutKey(payout));
  return {
    claimable: groups.claimable.filter(isOpen),
    upcoming: groups.upcoming.filter(isOpen),
    claimed: [...[...claimed].filter(([key]) => !known.has(key)).map(([, payout]) => payout), ...groups.claimed],
    expired: groups.expired.filter(isOpen),
  };
}

/** True while the API still offers something that has been claimed. */
export function isBehind(claimable: readonly Payout[], claimed: ReadonlyMap<string, Payout>): boolean {
  return claimable.some((payout) => claimed.has(payoutKey(payout)));
}

/**
 * What somebody else has claimed in a transaction that the page doesn't know yet. The API only sends the newest claimed
 * payouts by itself, so it has to be asked about the others. While it is behind, it doesn't know them either.
 */
export function withoutTransaction(groups: PayoutGroups, claimed: ReadonlyMap<string, Payout>): Payout[] {
  if (isBehind(groups.claimable, claimed)) return [];
  const known = new Set(groups.claimed.map(payoutKey));
  return [...claimed].filter(([key, { claim }]) => claim === null && !known.has(key)).map(([, payout]) => payout);
}
