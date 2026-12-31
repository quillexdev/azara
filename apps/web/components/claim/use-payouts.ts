"use client";

import type { Address } from "@azara/protocol";
import type { AccountPayoutsResponse, PayoutStatus } from "@azara/protocol/api";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { isBehind, PAGE_SIZE } from "@/lib/claims/payouts.ts";
import type { FirstPages, Payout, PayoutGroups } from "@/lib/claims/payouts.ts";
import type { First } from "@/lib/first-answer.ts";

/** New payouts appear on their own. */
const POLL_MS = 15_000;
/** While the API doesn't know yet what this visit has claimed. */
const CATCH_UP_MS = 2_000;
const MOST_CLAIMABLE_PAGES = 10;
const ASK_AGAIN_MS = 10_000;

type Pages = InfiniteData<AccountPayoutsResponse, string | undefined>;
type Claimed = ReadonlyMap<string, Payout>;

const itemsOf = (data: Pages | undefined): Payout[] => data?.pages.flatMap(({ items }) => items) ?? [];

type GroupOptions = { first: First<FirstPages> | null; claimed: Claimed; pollMs: number | ((data: Pages | undefined) => number) };

function useGroup(account: Address, status: PayoutStatus, { first, claimed, pollMs }: GroupOptions) {
  const page = first?.data?.[status];
  return useInfiniteQuery({
    queryKey: ["payouts", account, status],
    queryFn: async ({ pageParam, signal }) => {
      // It brings many schemas along, and the page can be read without them.
      const { api } = await import("@/lib/api.ts");
      return await api.accountPayouts(
        account,
        { status, limit: PAGE_SIZE[status], cursor: pageParam },
        // An answer that the browser kept doesn't know what this visit has claimed.
        { signal, ...(claimed.size > 0 ? { cache: "no-store" } : {}) },
      );
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ nextCursor }) => nextCursor ?? undefined,
    refetchInterval: ({ state }) => (typeof pollMs === "number" ? pollMs : pollMs(state.data)),
    initialData: page === undefined ? undefined : { pages: [page], pageParams: [undefined] },
    initialDataUpdatedAt: (first?.at ?? 0) * 1_000,
  });
}

/** The payouts of an address in their four groups, kept up to date. `first` is what the server knows already. */
export function usePayouts(account: Address, first: First<FirstPages> | null, claimed: Claimed) {
  const claimable = useGroup(account, "claimable", {
    first, claimed, pollMs: (data) => (isBehind(itemsOf(data), claimed) ? CATCH_UP_MS : POLL_MS),
  });
  const rest = { first, claimed, pollMs: isBehind(itemsOf(claimable.data), claimed) ? CATCH_UP_MS : POLL_MS };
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
    /** The time on the chain when the API answered. The server and the browser agree about it, unlike about the time of day. */
    asOf: claimable.data?.pages[0]?.asOfTime ?? 0,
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

type Found = (payout: Payout, claim: NonNullable<Payout["claim"]>) => void;

/** Asks the API who has claimed each of these payouts, a few at a time, until it knows. */
export function useOthersClaims(account: Address, payouts: readonly Payout[], onFound: Found) {
  const asked = useRef(new Map<string, number>());
  useQuery({
    queryKey: ["claims of others", account],
    queryFn: async ({ signal }) => {
      const { askForClaims } = await import("@/lib/claims/others.ts");
      await askForClaims({ account, payouts, asked: asked.current, onFound, signal });
      return null;
    },
    enabled: payouts.length > 0,
    refetchInterval: ASK_AGAIN_MS,
    retry: false,
    staleTime: 0,
  });
}
