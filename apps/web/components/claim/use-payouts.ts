"use client";

import type { Address } from "@azara/protocol";
import type { AccountPayoutsResponse, PayoutStatus } from "@azara/protocol/api";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "@/lib/api.ts";
import { payoutKey } from "@/lib/claims/payouts.ts";
import type { Payout, PayoutGroups } from "@/lib/claims/payouts.ts";

/** New payouts appear on their own. */
const POLL_MS = 15_000;
/** While the API doesn't know yet what this visit has claimed. */
const CATCH_UP_MS = 2_000;
const PAGE_SIZE = 20;
/** `Claim all` has to know all of them, so these come in the largest pages there are. */
const CLAIMABLE_PAGE_SIZE = 100;
const MOST_CLAIMABLE_PAGES = 10;

type Pages = InfiniteData<AccountPayoutsResponse, string | undefined>;
type Claimed = ReadonlyMap<string, Payout>;

const itemsOf = (data: Pages | undefined): Payout[] => data?.pages.flatMap(({ items }) => items) ?? [];
const isBehind = (data: Pages | undefined, claimed: Claimed) => itemsOf(data).some((payout) => claimed.has(payoutKey(payout)));

type GroupOptions = { limit: number; claimed: Claimed; pollMs: number | ((data: Pages | undefined) => number) };

function useGroup(account: Address, status: PayoutStatus, { limit, claimed, pollMs }: GroupOptions) {
  return useInfiniteQuery({
    queryKey: ["payouts", account, status],
    queryFn: ({ pageParam, signal }) =>
      // An answer that the browser kept doesn't know what this visit has claimed.
      api.accountPayouts(account, { status, limit, cursor: pageParam }, { signal, ...(claimed.size > 0 ? { cache: "no-store" } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    refetchInterval: ({ state }) => (typeof pollMs === "number" ? pollMs : pollMs(state.data)),
  });
}

/** The payouts of an address in their four groups, kept up to date. */
export function usePayouts(account: Address, claimed: Claimed) {
  const claimable = useGroup(account, "claimable", {
    limit: CLAIMABLE_PAGE_SIZE, claimed, pollMs: (data) => (isBehind(data, claimed) ? CATCH_UP_MS : POLL_MS),
  });
  const rest = { limit: PAGE_SIZE, claimed, pollMs: isBehind(claimable.data, claimed) ? CATCH_UP_MS : POLL_MS };
  const upcoming = useGroup(account, "upcoming", rest);
  const done = useGroup(account, "claimed", rest);
  const expired = useGroup(account, "expired", rest);

  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = claimable;
  const isMissingSome = hasNextPage && (claimable.data?.pages.length ?? 0) < MOST_CLAIMABLE_PAGES;
  useEffect(() => {
    if (isMissingSome && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [isMissingSome, isFetching, isFetchNextPageError, fetchNextPage]);

  const queries = { claimable, upcoming, claimed: done, expired } satisfies Record<PayoutStatus, unknown>;
  const all = Object.values(queries);
  const groups: PayoutGroups = {
    claimable: itemsOf(claimable.data), upcoming: itemsOf(upcoming.data), claimed: itemsOf(done.data), expired: itemsOf(expired.data),
  };
  return {
    groups,
    /** Nothing is shown before all four groups are here, so that nothing jumps. */
    isLoading: all.some(({ isPending }) => isPending) || isMissingSome,
    error: all.find(({ isLoadingError }) => isLoadingError)?.error ?? (isMissingSome && isFetchNextPageError ? claimable.error : null),
    retry: () => { for (const query of all) if (query.isError) void query.refetch(); },
    /** Null when there is nothing older than what is shown. */
    more: (status: PayoutStatus) => {
      const query = queries[status];
      return query.hasNextPage ? { label: "Show more", isLoading: query.isFetchingNextPage, load: () => void query.fetchNextPage() } : null;
    },
  };
}
