"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { First } from "@/lib/first-answer.ts";
import { contactOf } from "./contact.ts";
import type { Contact } from "./contact.ts";

const REFRESH_MS = 15_000;

export type Live<T> = {
  /** The last answer. It stays when the API falls silent. */
  data: T | undefined;
  contact: Contact;
  /** When the last answer came, in Unix seconds, and 0 before the first one. */
  answeredAt: number;
  /** Why the last round that failed had no answer. */
  error: Error | null;
  retry: () => void;
};

/**
 * Asks the API again every 15 seconds while somebody looks at the page. The server puts the first answer
 * into the page, so that nothing moves when the browser takes over.
 */
export function useLive<T>(name: string, load: (signal: AbortSignal) => Promise<T>, first: First<T>): Live<T> {
  const query = useQuery({
    queryKey: [name],
    queryFn: ({ signal }) => load(signal),
    refetchInterval: REFRESH_MS,
    initialData: first.data ?? undefined,
    initialDataUpdatedAt: first.at * 1_000,
  });
  const { data, dataUpdatedAt, error, refetch } = query;
  // The library forgets the error while it asks again, and the page would change its text twice each round.
  const [lastError, setLastError] = useState(error);
  if (error !== null && error !== lastError) setLastError(error);
  return {
    data,
    contact: contactOf(query),
    answeredAt: Math.floor(dataUpdatedAt / 1_000),
    error: error ?? lastError,
    retry: () => {
      void refetch();
    },
  };
}
