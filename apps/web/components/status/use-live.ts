"use client";

import { useQuery } from "@tanstack/react-query";
import { contactOf } from "./contact.ts";
import type { Contact } from "./contact.ts";

const REFRESH_MS = 15_000;

export type Live<T> = {
  /** The last answer. It stays when the API falls silent. */
  data: T | undefined;
  contact: Contact;
  /** When the last answer came by the clock of this browser, in Unix seconds. */
  answeredAt: number;
  /** Why the last round had no answer. */
  error: Error | null;
  retry: () => void;
};

/**
 * Asks the API again every 15 seconds while somebody looks at the page. The server puts the first answer
 * into the page, so that nothing moves when the browser takes over.
 */
export function useLive<T>(name: string, load: (signal: AbortSignal) => Promise<T>, first: T | null): Live<T> {
  const query = useQuery({
    queryKey: [name],
    queryFn: ({ signal }) => load(signal),
    refetchInterval: REFRESH_MS,
    initialData: first ?? undefined,
  });
  const { data, dataUpdatedAt, error, refetch } = query;
  return {
    data,
    contact: contactOf(query),
    answeredAt: Math.floor(dataUpdatedAt / 1_000),
    error,
    retry: () => {
      void refetch();
    },
  };
}
