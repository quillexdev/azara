"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/ui/error-state.tsx";

type Props = { error: Error & { digest?: string }; retry: () => void };

/** Catches what a page didn't expect. Pages handle a silent API themselves, with an ErrorState. */
export default function PageError({ error, retry }: Props) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const text = error.digest === undefined ? "Something went wrong." : `Something went wrong. Reference: ${error.digest}`;
  return (
    <div className="page-width py-18">
      <ErrorState explanation={{ text, action: "retry" }} onRetry={retry} />
    </div>
  );
}
