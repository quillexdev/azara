"use client";

import type { DistributorResponse } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api.ts";
import { settings } from "@/lib/config.ts";
import { isBehind } from "./catch-up.ts";

const POLL_MS = 15_000;
/** For a minute after every change, and as long as the API doesn't know what the chain says. */
const CATCH_UP_MS = 2_000;
const BUSY_FOR_MS = 60_000;

/** A distributor as the API describes it, together with what its contract says about rights and changes. */
export function useManaged(initial: DistributorResponse) {
  const { address } = initial;
  const [changedAt, setChangedAt] = useState(0);
  const hasJustChanged = () => Date.now() - changedAt < BUSY_FOR_MS;
  const chain = useQuery({
    queryKey: ["on chain", address],
    queryFn: async () => {
      const [{ publicClient }, { readOnChain }] = await Promise.all([import("@/lib/chain.ts"), import("./on-chain.ts")]);
      return await readOnChain(publicClient, settings.factory, address);
    },
    // The first answer after a change can come from a node that is still a block behind.
    refetchInterval: () => (hasJustChanged() ? CATCH_UP_MS : POLL_MS),
  });
  const onChain = chain.data;
  const { data: distributor, refetch } = useQuery({
    queryKey: ["distributor", address],
    queryFn: ({ signal }) => api.distributor(address, { signal, cache: "no-store" }),
    initialData: initial,
    refetchInterval: ({ state: { data } }) => {
      const isCatchingUp = data !== undefined && onChain !== undefined && isBehind(data, onChain);
      return isCatchingUp || hasJustChanged() ? CATCH_UP_MS : POLL_MS;
    },
  });
  return {
    distributor,
    /** Undefined until the chain has answered for the first time. */
    onChain,
    isUnreachable: onChain === undefined && chain.isError,
    /** After a transaction or a signature: both sources are read again, and more often than usual. */
    refresh: () => {
      setChangedAt(Date.now());
      void chain.refetch();
      void refetch();
    },
  };
}
