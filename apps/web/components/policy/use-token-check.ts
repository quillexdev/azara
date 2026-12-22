"use client";

import { ZERO_ADDRESS } from "@azara/protocol";
import type { Address } from "@azara/protocol";
import type { PreflightResponse } from "@azara/protocol/api";
import { useQuery } from "@tanstack/react-query";
import { readAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { ApiError, explainError, STILL_READING } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { isStillReading, PAUSE_MS, REPEATS } from "@/lib/policy-form/publish.ts";

/** The API keeps a good result for as long. */
const FRESH_MS = 10 * 60_000;

export type TokenCheck = {
  /** Null while the text in the field is no address. */
  address: Address | null;
  check: PreflightResponse | null;
  isChecking: boolean;
  /** The API has said that this one takes longer. */
  isSlow: boolean;
  problem: Explanation | null;
  checkAgain: () => void;
};

const isSilent = (error: unknown) => error instanceof ApiError && error.code === "UNREACHABLE";

/** Asks what Azara knows about a token as soon as its address is complete. */
export function useTokenCheck(text: string): TokenCheck {
  const { address } = readAddress(text);
  const { data, error, isFetching, failureReason, refetch } = useQuery({
    queryKey: ["token", address],
    queryFn: ({ signal }) => api.preflight(address ?? ZERO_ADDRESS, { signal }),
    enabled: address !== null && address !== ZERO_ADDRESS,
    staleTime: FRESH_MS,
    retry: (failures, reason) => failures < REPEATS && (isStillReading(reason) || isSilent(reason)),
    retryDelay: PAUSE_MS,
  });
  return {
    address,
    check: data ?? null,
    isChecking: isFetching && data === undefined,
    isSlow: isStillReading(failureReason),
    problem: error === null || isFetching ? null : isStillReading(error) ? { text: STILL_READING, action: "retry" } : explainError(error),
    checkAgain: () => void refetch(),
  };
}
