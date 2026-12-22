"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/errors.ts";

const RETRIES = 2;

/**
 * For pages that load their data in the browser. Put it into the `layout.tsx` of such a route and
 * nowhere else, so that the other pages don't load it.
 */
export function Queries({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Only silence is worth another try. An answer such as "not found" stays the same.
            retry: (failures, error) => failures < RETRIES && error instanceof ApiError && error.code === "UNREACHABLE",
            staleTime: 10_000,
          },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
