"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button.tsx";
import { CANNOT_LOAD } from "@/lib/errors.ts";

type Props = { error: Error & { digest?: string }; retry: () => void };

/** Catches what a page didn't expect. Pages handle a silent API themselves, with an ErrorState. */
export default function PageError({ error, retry }: Props) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="page-width grid justify-items-start gap-6 py-18">
      <h1 className="text-38">Something went wrong.</h1>
      <p>{CANNOT_LOAD}</p>
      {error.digest !== undefined && <p className="text-15 text-muted">Reference: {error.digest}</p>}
      <Button onClick={retry} variant="secondary">
        Try again
      </Button>
    </div>
  );
}
