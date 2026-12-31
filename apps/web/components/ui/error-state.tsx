"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { ReactNode } from "react";
import { CANNOT_LOAD } from "@/lib/errors.ts";
import type { Explanation } from "@/lib/errors.ts";
import { Button } from "./button.tsx";
import { AlertIcon } from "./icons.tsx";

type Props = {
  /** From `explainError`. Without one, the API is taken to be down. */
  explanation?: Explanation | undefined;
  /** What `Try again` does. Without it, the server renders the page again. */
  onRetry?: () => void;
  /** True while another try is on its way. */
  isRetrying?: boolean;
  /** Something other than trying again, for example a link. */
  action?: ReactNode;
};

/** Takes the place of what could not be shown. */
export function ErrorState({ explanation = { text: CANNOT_LOAD, action: "retry" }, onRetry, isRetrying = false, action }: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const retry = () => {
    startTransition(() => {
      if (onRetry === undefined) router.refresh();
      else onRetry();
    });
  };
  return (
    <div className="flex w-full gap-3 border-y border-line py-8" role="alert">
      <AlertIcon className="mt-0.5 text-danger" />
      <div className="grid max-w-measure justify-items-start gap-4">
        <p>{explanation.text}</p>
        {explanation.action === "retry" && (
          <Button isLoading={isPending || isRetrying} onClick={retry} variant="secondary">
            Try again
          </Button>
        )}
        {action}
      </div>
    </div>
  );
}
